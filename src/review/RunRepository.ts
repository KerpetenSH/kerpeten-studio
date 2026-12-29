import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { CommandRunner } from "../process/CommandRunner.ts";
import type { KnownPlatform } from "../shared/types/api.ts";
import { ShadowBase, type ShadowBaseResult, type ShadowFile } from "./ShadowBase.ts";

const RUN_ID_PATTERN = /^[0-9a-f-]{8,64}$/i;

const GIT_CLEAN_ENV: Record<string, string | undefined> = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_LFS_SKIP_SMUDGE: "1",
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_NO_REPLACE_OBJECTS: undefined,
};

export interface RunRepoSetup {
  readonly runDir: string;
  readonly repoDir: string;
  readonly extraContextPath: string | null;
  readonly shadow: ShadowBaseResult;
}

export class RunRepository {
  private readonly runsDir: string;

  private readonly runner: CommandRunner;

  private readonly shadowBase: ShadowBase;

  public constructor(runsDir: string, runner: CommandRunner) {
    this.runsDir = runsDir;
    this.runner = runner;
    this.shadowBase = new ShadowBase(runner);
  }

  public async prepare(input: {
    readonly runId: string;
    readonly cacheDir: string;
    readonly originUrl: string;
    readonly baseSha: string;
    readonly headSha: string;
    readonly expectedChangedFiles: readonly string[];
    readonly shadowFiles: readonly ShadowFile[];
    readonly effectiveConfigJson: string | null;
    readonly platform: KnownPlatform;
    readonly host: string;
    readonly extraContext: string | null;
    readonly signal?: AbortSignal;
  }): Promise<RunRepoSetup> {
    if (!RUN_ID_PATTERN.test(input.runId)) {
      throw new RangeError(`Invalid runId: ${input.runId}`);
    }

    const runDir = join(this.runsDir, input.runId);
    const repoDir = join(runDir, "repo");

    mkdirSync(repoDir, { recursive: true, mode: 0o700 });

    const initRes = await this.git(repoDir, ["init", "-q"], input.signal);

    if (initRes.exitCode !== 0) {
      throw new Error(`Failed to create throwaway run repository: ${initRes.stderr.trim()}`);
    }

    const cacheObjects = join(input.cacheDir, "objects");
    const infoDir = join(repoDir, ".git", "objects", "info");

    mkdirSync(infoDir, { recursive: true });
    writeFileSync(join(infoDir, "alternates"), `${cacheObjects}\n`, "utf8");

    await this.git(repoDir, ["remote", "add", "origin", input.originUrl], input.signal);

    const checkoutRes = await this.git(repoDir, ["checkout", "--detach", "-q", input.headSha], input.signal);

    if (checkoutRes.exitCode !== 0) {
      throw new Error(`Failed to checkout MR head ${input.headSha}: ${checkoutRes.stderr.trim()}`);
    }

    const shadow = await this.shadowBase.apply({
      repoDir,
      baseSha: input.baseSha,
      headSha: input.headSha,
      files: input.shadowFiles,
      expectedChangedFiles: input.expectedChangedFiles,
      signal: input.signal,
    });

    await this.applyConfigOverlay({
      repoDir,
      mrTouchesConfig: input.expectedChangedFiles.includes(".kerpeten.yml"),
      effectiveConfigJson: input.effectiveConfigJson,
      platform: input.platform,
      host: input.host,
      signal: input.signal,
    });

    let extraContextPath: string | null = null;

    if (input.extraContext !== null && input.extraContext.trim() !== "") {
      extraContextPath = join(runDir, "extra-context.md");
      writeFileSync(extraContextPath, input.extraContext, "utf8");
    }

    return { runDir, repoDir, extraContextPath, shadow };
  }

  public cleanup(runId: string): void {
    if (!RUN_ID_PATTERN.test(runId)) return;

    const target = resolve(this.runsDir, runId);
    const expectedParent = resolve(this.runsDir);

    if (dirname(target) !== expectedParent) return;

    try {
      rmSync(target, { recursive: true, force: true });
    } catch {
      return;
    }
  }

  private async applyConfigOverlay(input: {
    readonly repoDir: string;
    readonly mrTouchesConfig: boolean;
    readonly effectiveConfigJson: string | null;
    readonly platform: KnownPlatform;
    readonly host: string;
    readonly signal?: AbortSignal;
  }): Promise<void> {
    const configPath = join(input.repoDir, ".kerpeten.yml");
    const isSelfHosted = input.host !== "github.com" && input.host !== "gitlab.com";

    if (!input.mrTouchesConfig) {
      if (input.effectiveConfigJson === null) return;

      const trackedRes = await this.git(input.repoDir, ["ls-files", "--error-unmatch", ".kerpeten.yml"], input.signal);

      if (trackedRes.exitCode === 0) {
        await this.git(input.repoDir, ["update-index", "--skip-worktree", ".kerpeten.yml"], input.signal);
      }

      writeFileSync(configPath, `${input.effectiveConfigJson}\n`, "utf8");

      return;
    }

    if (isSelfHosted && existsSync(configPath)) {
      const current = readFileSync(configPath, "utf8");

      try {
        const parsed = Bun.YAML.parse(current) as Record<string, unknown> | null;

        if (parsed !== null && typeof parsed === "object" && !("platform" in parsed)) {
          const trackedRes = await this.git(
            input.repoDir,
            ["ls-files", "--error-unmatch", ".kerpeten.yml"],
            input.signal,
          );

          if (trackedRes.exitCode === 0) {
            await this.git(input.repoDir, ["update-index", "--skip-worktree", ".kerpeten.yml"], input.signal);
          }

          const suffix = current.endsWith("\n") ? "" : "\n";
          const next = `${current}${suffix}platform: ${input.platform}\n`;

          Bun.YAML.parse(next);
          writeFileSync(configPath, next, "utf8");
        }
      } catch (error) {
        throw new Error(
          `MR modifies .kerpeten.yml and self-hosted platform overlay failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  private async git(cwd: string, args: readonly string[], signal?: AbortSignal) {
    return this.runner.run(["git", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      env: GIT_CLEAN_ENV,
      timeoutMs: 30_000,
      signal,
    });
  }
}
