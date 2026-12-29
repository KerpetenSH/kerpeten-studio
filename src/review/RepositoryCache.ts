import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CommandRunner } from "../process/CommandRunner.ts";
import type { KnownPlatform, ProjectDetail } from "../shared/types/api.ts";

const GIT_CLEAN_ENV: Record<string, string | undefined> = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_LFS_SKIP_SMUDGE: "1",
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_NO_REPLACE_OBJECTS: undefined,
};

const SAFE_CONFIG_PREFIXES = ["core.sshcommand", "credential.", "http.", "url."];

export interface CachePrepareResult {
  readonly cacheDir: string;
  readonly originUrl: string;
  readonly borrowedUserObjects: boolean;
}

export class RepositoryCache {
  private readonly reposDir: string;

  private readonly runner: CommandRunner;

  private readonly locks = new Map<string, Promise<void>>();

  public constructor(reposDir: string, runner: CommandRunner) {
    this.reposDir = reposDir;
    this.runner = runner;
  }

  public cachePath(projectId: string): string {
    return join(this.reposDir, `${projectId}.git`);
  }

  public async fetchMergeRequest(input: {
    readonly project: ProjectDetail;
    readonly platform: KnownPlatform;
    readonly mrNumber: number;
    readonly headSha: string;
    readonly baseSha: string;
    readonly targetBranch: string;
    readonly signal?: AbortSignal;
    readonly onLog?: (message: string) => void;
  }): Promise<CachePrepareResult> {
    const release = await this.acquireLock(input.project.id);

    try {
      const cacheDir = this.cachePath(input.project.id);
      const originRes = await this.git(input.project.path, ["remote", "get-url", "origin"], input.signal);

      if (originRes.exitCode !== 0 || originRes.stdout.trim() === "") {
        throw new Error(`Could not read origin remote URL from ${input.project.path}`);
      }

      const originUrl = originRes.stdout.trim();
      const canBorrow = !input.project.isShallow && !input.project.isPartial;

      if (!existsSync(cacheDir)) {
        mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
        const initRes = await this.git(cacheDir, ["init", "--bare", "-q"], input.signal);

        if (initRes.exitCode !== 0) {
          throw new Error(`Failed to initialize bare cache repo: ${initRes.stderr.trim()}`);
        }
      }

      if (canBorrow) {
        const userObjects = join(input.project.commonDir, "objects");

        if (existsSync(userObjects)) {
          const infoDir = join(cacheDir, "objects", "info");

          mkdirSync(infoDir, { recursive: true });
          writeFileSync(join(infoDir, "alternates"), `${userObjects}\n`, "utf8");
        }
      } else {
        input.onLog?.("Project clone is shallow or partial; fetching directly into Studio cache (first run may take longer)");
      }

      await this.git(cacheDir, ["remote", "remove", "origin"], input.signal);
      await this.git(cacheDir, ["remote", "add", "origin", originUrl], input.signal);
      await this.copyAuthConfig(input.project.path, cacheDir, input.signal);

      const hasHead = await this.hasCommit(cacheDir, input.headSha, input.signal);
      const hasBase = await this.hasCommit(cacheDir, input.baseSha, input.signal);

      if (!hasHead || !hasBase) {
        const mrRef =
          input.platform === "github"
            ? `+refs/pull/${input.mrNumber}/head:refs/studio/mr/${input.mrNumber}/head`
            : `+refs/merge-requests/${input.mrNumber}/head:refs/studio/mr/${input.mrNumber}/head`;

        const targetRef = `+refs/heads/${input.targetBranch}:refs/studio/base/${input.mrNumber}/target`;

        input.onLog?.(`Fetching MR #${input.mrNumber} refs from origin into Studio cache`);
        const fetchRes = await this.git(cacheDir, ["fetch", "--no-tags", "origin", mrRef, targetRef], input.signal);

        if (fetchRes.exitCode !== 0) {
          throw new Error(`git fetch failed: ${fetchRes.stderr.trim() || fetchRes.stdout.trim()}`);
        }
      }

      if (!(await this.hasCommit(cacheDir, input.headSha, input.signal))) {
        const bySha = await this.git(
          cacheDir,
          ["fetch", "--no-tags", "origin", input.headSha],
          input.signal,
        );

        if (bySha.exitCode !== 0 || !(await this.hasCommit(cacheDir, input.headSha, input.signal))) {
          throw new Error(`MR #${input.mrNumber} head commit ${input.headSha} could not be fetched; the MR may have moved`);
        }
      }

      if (!(await this.hasCommit(cacheDir, input.baseSha, input.signal))) {
        const byBase = await this.git(cacheDir, ["fetch", "--no-tags", "origin", input.baseSha], input.signal);

        if (byBase.exitCode !== 0 || !(await this.hasCommit(cacheDir, input.baseSha, input.signal))) {
          throw new Error(`MR #${input.mrNumber} base commit ${input.baseSha} could not be fetched from origin`);
        }
      }

      await this.git(
        cacheDir,
        ["update-ref", `refs/studio/mr/${input.mrNumber}/${input.headSha}`, input.headSha],
        input.signal,
      );
      await this.git(
        cacheDir,
        ["update-ref", `refs/studio/base/${input.mrNumber}/${input.baseSha}`, input.baseSha],
        input.signal,
      );

      return { cacheDir, originUrl, borrowedUserObjects: canBorrow };
    } finally {
      release();
    }
  }

  public async changedFiles(
    cacheDir: string,
    baseSha: string,
    headSha: string,
    signal?: AbortSignal,
  ): Promise<string[]> {
    const mergeBaseRes = await this.git(cacheDir, ["merge-base", baseSha, headSha], signal);
    const fromSha = mergeBaseRes.exitCode === 0 ? mergeBaseRes.stdout.trim() : baseSha;
    const diffRes = await this.git(cacheDir, ["diff", "--name-only", `${fromSha}..${headSha}`], signal);

    if (diffRes.exitCode !== 0) return [];

    return diffRes.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .sort();
  }

  private async hasCommit(repoDir: string, sha: string, signal?: AbortSignal): Promise<boolean> {
    const res = await this.git(repoDir, ["cat-file", "-e", `${sha}^{commit}`], signal);

    return res.exitCode === 0;
  }

  private async copyAuthConfig(sourceRepo: string, cacheDir: string, signal?: AbortSignal): Promise<void> {
    const listRes = await this.git(sourceRepo, ["config", "--local", "--list"], signal);

    if (listRes.exitCode !== 0) return;

    for (const line of listRes.stdout.split(/\r?\n/)) {
      const eq = line.indexOf("=");

      if (eq <= 0) continue;

      const key = line.slice(0, eq).trim();
      const value = line.slice(eq + 1);
      const lower = key.toLowerCase();

      if (SAFE_CONFIG_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
        await this.git(cacheDir, ["config", key, value], signal);
      }
    }
  }

  private async git(cwd: string, args: readonly string[], signal?: AbortSignal) {
    return this.runner.run(["git", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      env: GIT_CLEAN_ENV,
      timeoutMs: 120_000,
      signal,
    });
  }

  private async acquireLock(projectId: string): Promise<() => void> {
    while (this.locks.has(projectId)) {
      await this.locks.get(projectId);
    }

    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });

    this.locks.set(projectId, promise);

    return () => {
      this.locks.delete(projectId);
      release();
    };
  }
}
