import { rmSync } from "node:fs";
import { join } from "node:path";
import type { CommandRunner } from "../process/CommandRunner.ts";

export interface ShadowFile {
  readonly path: string;
  readonly content: string;
}

export interface ShadowBaseResult {
  readonly applied: boolean;
  readonly syntheticMergeBaseSha: string | null;
  readonly syntheticBaseSha: string | null;
}

const GIT_CLEAN_ENV: Record<string, string | undefined> = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_LFS_SKIP_SMUDGE: "1",
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_NO_REPLACE_OBJECTS: undefined,
};

export class ShadowBase {
  private readonly runner: CommandRunner;

  public constructor(runner: CommandRunner) {
    this.runner = runner;
  }

  public static rewriteRawCommit(rawCommit: string, oldParent: string, newParent: string): string {
    const splitIdx = rawCommit.indexOf("\n\n");
    const headerBlock = splitIdx >= 0 ? rawCommit.slice(0, splitIdx) : rawCommit;
    const bodyBlock = splitIdx >= 0 ? rawCommit.slice(splitIdx + 2) : "";
    const lines = headerBlock.split("\n");
    const outHeaders: string[] = [];
    let skippingContinuation = false;

    for (const line of lines) {
      if (skippingContinuation) {
        if (line.startsWith(" ")) continue;

        skippingContinuation = false;
      }

      if (line.startsWith("gpgsig ") || line.startsWith("gpgsig-sha256 ") || line.startsWith("mergetag ")) {
        skippingContinuation = true;
        continue;
      }

      if (line === `parent ${oldParent}`) {
        outHeaders.push(`parent ${newParent}`);
        continue;
      }

      outHeaders.push(line);
    }

    return `${outHeaders.join("\n")}\n\n${bodyBlock}`;
  }

  public async apply(input: {
    readonly repoDir: string;
    readonly baseSha: string;
    readonly headSha: string;
    readonly files: readonly ShadowFile[];
    readonly expectedChangedFiles: readonly string[];
    readonly signal?: AbortSignal;
  }): Promise<ShadowBaseResult> {
    if (input.files.length === 0) {
      return { applied: false, syntheticMergeBaseSha: null, syntheticBaseSha: null };
    }

    const { repoDir, baseSha, headSha, files, signal } = input;
    const tempIndex = join(repoDir, ".git", `studio-shadow-${Bun.randomUUIDv7()}.index`);

    try {
      const readTreeRes = await this.git(repoDir, ["read-tree", `${baseSha}^{tree}`], {
        env: { GIT_INDEX_FILE: tempIndex },
        signal,
      });

      if (readTreeRes.exitCode !== 0) {
        throw new Error(`shadow base read-tree failed: ${readTreeRes.stderr.trim()}`);
      }

      for (const file of files) {
        const hashRes = await this.git(repoDir, ["hash-object", "-w", "--stdin"], {
          stdin: file.content,
          signal,
        });

        if (hashRes.exitCode !== 0) {
          throw new Error(`shadow base hash-object failed for ${file.path}: ${hashRes.stderr.trim()}`);
        }

        const blobSha = hashRes.stdout.trim();
        const updateRes = await this.git(
          repoDir,
          ["update-index", "--add", "--cacheinfo", `100644,${blobSha},${file.path}`],
          { env: { GIT_INDEX_FILE: tempIndex }, signal },
        );

        if (updateRes.exitCode !== 0) {
          throw new Error(`shadow base update-index failed for ${file.path}: ${updateRes.stderr.trim()}`);
        }
      }

      const writeTreeRes = await this.git(repoDir, ["write-tree"], {
        env: { GIT_INDEX_FILE: tempIndex },
        signal,
      });

      if (writeTreeRes.exitCode !== 0) {
        throw new Error(`shadow base write-tree failed: ${writeTreeRes.stderr.trim()}`);
      }

      const newTreeSha = writeTreeRes.stdout.trim();
      const origTreeRes = await this.git(repoDir, ["rev-parse", `${baseSha}^{tree}`], { signal });
      const origTreeSha = origTreeRes.stdout.trim();

      const rawBaseRes = await this.git(repoDir, ["cat-file", "commit", baseSha], { signal });

      if (rawBaseRes.exitCode !== 0) {
        throw new Error(`shadow base cat-file commit failed: ${rawBaseRes.stderr.trim()}`);
      }

      const parentShas = this.extractParents(rawBaseRes.stdout);
      const commitEnv: Record<string, string | undefined> = {
        GIT_AUTHOR_NAME: "Kerpeten Studio",
        GIT_AUTHOR_EMAIL: "studio@local",
        GIT_COMMITTER_NAME: "Kerpeten Studio",
        GIT_COMMITTER_EMAIL: "studio@local",
        GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
        GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
      };

      const parentArgs = parentShas.flatMap((parent) => ["-p", parent]);
      const mergeBaseCommitRes = await this.git(
        repoDir,
        ["commit-tree", origTreeSha, ...parentArgs, "-m", "kerpeten-studio synthetic merge base"],
        { env: commitEnv, signal },
      );

      if (mergeBaseCommitRes.exitCode !== 0) {
        throw new Error(`shadow base merge-base commit-tree failed: ${mergeBaseCommitRes.stderr.trim()}`);
      }

      const syntheticMergeBaseSha = mergeBaseCommitRes.stdout.trim();

      const shadowBaseCommitRes = await this.git(
        repoDir,
        ["commit-tree", newTreeSha, "-p", syntheticMergeBaseSha, "-m", "kerpeten-studio synthetic base"],
        { env: commitEnv, signal },
      );

      if (shadowBaseCommitRes.exitCode !== 0) {
        throw new Error(`shadow base commit-tree failed: ${shadowBaseCommitRes.stderr.trim()}`);
      }

      const syntheticBaseSha = shadowBaseCommitRes.stdout.trim();

      const revListRes = await this.git(repoDir, ["rev-list", "--parents", `${baseSha}..${headSha}`], { signal });

      if (revListRes.exitCode === 0) {
        for (const line of revListRes.stdout.split(/\r?\n/)) {
          const parts = line.trim().split(/\s+/);
          const commitSha = parts[0];
          const parents = parts.slice(1);

          if (commitSha === undefined || commitSha === "" || !parents.includes(baseSha)) continue;

          const rawCommitRes = await this.git(repoDir, ["cat-file", "commit", commitSha], { signal });

          if (rawCommitRes.exitCode !== 0) {
            throw new Error(`shadow base cat-file failed for ${commitSha}: ${rawCommitRes.stderr.trim()}`);
          }

          const rewritten = ShadowBase.rewriteRawCommit(rawCommitRes.stdout, baseSha, syntheticMergeBaseSha);
          const newCommitRes = await this.git(repoDir, ["hash-object", "-t", "commit", "-w", "--stdin"], {
            stdin: rewritten,
            signal,
          });

          if (newCommitRes.exitCode !== 0) {
            throw new Error(`shadow base rewrite commit failed for ${commitSha}: ${newCommitRes.stderr.trim()}`);
          }

          const replacementSha = newCommitRes.stdout.trim();
          const repRes = await this.git(repoDir, ["replace", "-f", commitSha, replacementSha], { signal });

          if (repRes.exitCode !== 0) {
            throw new Error(`shadow base git replace failed for ${commitSha}: ${repRes.stderr.trim()}`);
          }
        }
      }

      const replaceBaseRes = await this.git(repoDir, ["replace", "-f", baseSha, syntheticBaseSha], { signal });

      if (replaceBaseRes.exitCode !== 0) {
        throw new Error(`shadow base git replace base failed: ${replaceBaseRes.stderr.trim()}`);
      }

      await this.git(repoDir, ["config", "core.useReplaceRefs", "true"], { signal });

      await this.verify({
        repoDir,
        baseSha,
        headSha,
        files,
        expectedChangedFiles: input.expectedChangedFiles,
        signal,
      });

      return {
        applied: true,
        syntheticMergeBaseSha,
        syntheticBaseSha,
      };
    } finally {
      try {
        rmSync(tempIndex, { force: true });
      } catch {
        void 0;
      }
    }
  }

  private async verify(input: {
    readonly repoDir: string;
    readonly baseSha: string;
    readonly headSha: string;
    readonly files: readonly ShadowFile[];
    readonly expectedChangedFiles: readonly string[];
    readonly signal?: AbortSignal;
  }): Promise<void> {
    const headRes = await this.git(input.repoDir, ["rev-parse", "HEAD"], { signal: input.signal });

    if (headRes.exitCode !== 0 || headRes.stdout.trim() !== input.headSha) {
      throw new Error(`Shadow base verification failed: HEAD mismatch (${headRes.stdout.trim()} != ${input.headSha})`);
    }

    for (const file of input.files) {
      const showRes = await this.git(input.repoDir, ["cat-file", "-p", `${input.baseSha}:${file.path}`], {
        signal: input.signal,
      });

      if (showRes.exitCode !== 0 || showRes.stdout !== file.content) {
        throw new Error(`Shadow base verification failed: injected file ${file.path} mismatch`);
      }
    }

    const mbRes = await this.git(input.repoDir, ["merge-base", input.baseSha, input.headSha], { signal: input.signal });
    const fromSha = mbRes.exitCode === 0 ? mbRes.stdout.trim() : input.baseSha;
    const diffRes = await this.git(input.repoDir, ["diff", "--name-only", `${fromSha}..${input.headSha}`], {
      signal: input.signal,
    });

    if (diffRes.exitCode !== 0) {
      throw new Error(`Shadow base verification diff failed: ${diffRes.stderr.trim()}`);
    }

    const actual = diffRes.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .sort();

    const expected = [...input.expectedChangedFiles].sort();

    if (actual.length !== expected.length || actual.some((item, index) => item !== expected[index])) {
      throw new Error(
        `Shadow base verification failed: diff file list drifted (expected ${expected.length} files, got ${actual.length})`,
      );
    }
  }

  private extractParents(rawCommit: string): string[] {
    const splitIdx = rawCommit.indexOf("\n\n");
    const headerBlock = splitIdx >= 0 ? rawCommit.slice(0, splitIdx) : rawCommit;
    const parents: string[] = [];

    for (const line of headerBlock.split("\n")) {
      if (line.startsWith("parent ")) {
        parents.push(line.slice("parent ".length).trim());
      }
    }

    return parents;
  }

  private async git(
    cwd: string,
    args: readonly string[],
    options: {
      readonly env?: Record<string, string | undefined>;
      readonly stdin?: string;
      readonly signal?: AbortSignal;
    } = {},
  ) {
    return this.runner.run(["git", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      env: { ...GIT_CLEAN_ENV, ...options.env },
      stdin: options.stdin,
      timeoutMs: 30_000,
      signal: options.signal,
    });
  }
}
