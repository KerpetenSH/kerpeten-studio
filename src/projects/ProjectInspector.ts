import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { CommandRunner } from "../process/CommandRunner.ts";
import type { PiecePresence, PlatformKind, ProjectInspection } from "../shared/types/api.ts";
import { RemoteAddress } from "./RemoteAddress.ts";

export interface InspectedRepository {
  readonly path: string;
  readonly commonDir: string;
  readonly name: string;
  readonly platform: PlatformKind;
  readonly host: string | null;
  readonly remotePath: string | null;
  readonly defaultBranch: string | null;
  readonly currentBranch: string | null;
  readonly isShallow: boolean;
  readonly isPartial: boolean;
  readonly isSubmodule: boolean;
  readonly inspection: ProjectInspection;
}

const GIT_ENV_CLEAN: Record<string, string | undefined> = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_NO_REPLACE_OBJECTS: undefined,
};

export class ProjectInspector {
  private readonly runner: CommandRunner;

  public constructor(runner: CommandRunner) {
    this.runner = runner;
  }

  public async inspect(
    repoPath: string,
    isSubmodule: boolean,
    knownHosts: { readonly github?: ReadonlySet<string>; readonly gitlab?: ReadonlySet<string> } = {},
  ): Promise<InspectedRepository | null> {
    const commonRes = await this.git(repoPath, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);

    if (commonRes.exitCode !== 0) return null;

    const commonDir = commonRes.stdout.trim();

    if (commonDir === "") return null;

    const [remoteRes, branchRes, defaultBranch, shallowRes, partialRes] = await Promise.all([
      this.git(repoPath, ["remote", "get-url", "origin"]),
      this.git(repoPath, ["symbolic-ref", "--short", "HEAD"]),
      this.detectDefaultBranch(repoPath),
      this.git(repoPath, ["rev-parse", "--is-shallow-repository"]),
      this.git(repoPath, ["config", "--get-regexp", "^remote\\..*\\.promisor$"]),
    ]);

    const remoteUrl = remoteRes.exitCode === 0 ? remoteRes.stdout.trim() : "";
    const parsedRemote = remoteUrl !== "" ? RemoteAddress.parse(remoteUrl, knownHosts) : null;
    const currentBranch = branchRes.exitCode === 0 ? branchRes.stdout.trim() || null : null;
    const isShallow = shallowRes.exitCode === 0 && shallowRes.stdout.trim() === "true";
    const isPartial = partialRes.exitCode === 0 && partialRes.stdout.trim() !== "";

    const baseRef = await this.resolveBaseRef(repoPath, defaultBranch);
    const inspection = await this.inspectPieces(repoPath, baseRef);

    let platform: PlatformKind = parsedRemote?.platform ?? "unknown";

    if (platform === "unknown" && baseRef !== null) {
      const configPlatform = await this.detectConfiguredPlatform(repoPath, baseRef);

      if (configPlatform !== null) platform = configPlatform;
    }

    const name = parsedRemote?.path.split("/").pop() ?? basename(repoPath);

    return {
      path: repoPath,
      commonDir,
      name,
      platform,
      host: parsedRemote?.host ?? null,
      remotePath: parsedRemote?.path ?? null,
      defaultBranch,
      currentBranch,
      isShallow,
      isPartial,
      isSubmodule,
      inspection,
    };
  }

  public async readGitFile(repoPath: string, rev: string, filePath: string): Promise<string | null> {
    const res = await this.git(repoPath, ["cat-file", "-p", "--end-of-options", `${rev}:${filePath}`]);

    return res.exitCode === 0 ? res.stdout : null;
  }

  public async listGitTreePaths(repoPath: string, rev: string, folder: string): Promise<string[]> {
    const res = await this.git(repoPath, ["ls-tree", "-r", "--name-only", rev, "--", folder]);

    if (res.exitCode !== 0) return [];

    return res.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  private async detectDefaultBranch(repoPath: string): Promise<string | null> {
    const sym = await this.git(repoPath, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);

    if (sym.exitCode === 0) {
      const ref = sym.stdout.trim();

      if (ref.startsWith("origin/")) return ref.slice("origin/".length);

      if (ref !== "") return ref;
    }

    for (const candidate of ["main", "master"]) {
      const check = await this.git(repoPath, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${candidate}`]);

      if (check.exitCode === 0) return candidate;
    }

    for (const candidate of ["main", "master"]) {
      const check = await this.git(repoPath, ["rev-parse", "--verify", "--quiet", `refs/heads/${candidate}`]);

      if (check.exitCode === 0) return candidate;
    }

    return null;
  }

  private async resolveBaseRef(repoPath: string, defaultBranch: string | null): Promise<string | null> {
    if (defaultBranch !== null) {
      const remoteRef = `refs/remotes/origin/${defaultBranch}`;
      const remoteRes = await this.git(repoPath, ["rev-parse", "--verify", "--quiet", `${remoteRef}^{commit}`]);

      if (remoteRes.exitCode === 0) return remoteRes.stdout.trim();

      const localRes = await this.git(repoPath, ["rev-parse", "--verify", "--quiet", `refs/heads/${defaultBranch}^{commit}`]);

      if (localRes.exitCode === 0) return localRes.stdout.trim();
    }

    const headRes = await this.git(repoPath, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);

    return headRes.exitCode === 0 ? headRes.stdout.trim() : null;
  }

  private async inspectPieces(repoPath: string, baseRef: string | null): Promise<ProjectInspection> {
    const [baseConfigText, baseReviewMd, baseAgentsMd, baseClaudeMd] =
      baseRef === null
        ? [null, null, null, null]
        : await Promise.all([
            this.readGitFile(repoPath, baseRef, ".kerpeten.yml"),
            this.readGitFile(repoPath, baseRef, "REVIEW.md"),
            this.readGitFile(repoPath, baseRef, "AGENTS.md"),
            this.readGitFile(repoPath, baseRef, "CLAUDE.md"),
          ]);

    const wtConfigExists = existsSync(join(repoPath, ".kerpeten.yml"));
    const configPresence: PiecePresence =
      baseConfigText !== null ? "base" : wtConfigExists ? "worktree_only" : "missing";

    let configParseError: string | null = null;
    let skillPaths: string[] = [".kerpeten/skills"];
    let mcpCount = 0;
    let mcpPresence: PiecePresence = "missing";

    if (baseConfigText !== null) {
      try {
        const parsed = Bun.YAML.parse(baseConfigText) as Record<string, unknown> | null;

        if (parsed !== null && typeof parsed === "object") {
          const skillsSection = parsed.skills as { paths?: unknown } | undefined;

          if (skillsSection && Array.isArray(skillsSection.paths)) {
            skillPaths = skillsSection.paths.filter((item): item is string => typeof item === "string");
          }

          if ("mcp" in parsed) {
            if (Array.isArray(parsed.mcp)) {
              mcpCount = parsed.mcp.length;
              mcpPresence = mcpCount > 0 ? "base" : "missing";
            }
          }
        }
      } catch (error) {
        configParseError = error instanceof Error ? error.message : String(error);
      }
    } else if (wtConfigExists) {
      try {
        const text = readFileSync(join(repoPath, ".kerpeten.yml"), "utf8");
        const parsed = Bun.YAML.parse(text) as Record<string, unknown> | null;

        if (parsed !== null && typeof parsed === "object" && Array.isArray(parsed.mcp) && parsed.mcp.length > 0) {
          mcpCount = parsed.mcp.length;
          mcpPresence = "worktree_only";
        }
      } catch {
        mcpPresence = "missing";
      }
    }

    const wtReviewMd = existsSync(join(repoPath, "REVIEW.md"));
    const reviewMdPresence: PiecePresence =
      baseReviewMd !== null ? "base" : wtReviewMd ? "worktree_only" : "missing";

    const agentsFiles: string[] = [];

    if (baseAgentsMd !== null || existsSync(join(repoPath, "AGENTS.md"))) agentsFiles.push("AGENTS.md");

    if (baseClaudeMd !== null || existsSync(join(repoPath, "CLAUDE.md"))) agentsFiles.push("CLAUDE.md");

    let skillCount = 0;
    let skillsPresence: PiecePresence = "missing";

    if (baseRef !== null && skillPaths.length > 0) {
      const folderEntries = await Promise.all(
        skillPaths.map((folder) => this.listGitTreePaths(repoPath, baseRef, folder)),
      );

      for (const entries of folderEntries) {
        skillCount += entries.filter((entry) => entry.endsWith("/SKILL.md")).length;
      }

      if (skillCount > 0) skillsPresence = "base";
    }

    if (skillsPresence === "missing") {
      const wtSkills = this.countWorktreeSkills(repoPath, skillPaths);

      if (wtSkills > 0) {
        skillCount = wtSkills;
        skillsPresence = "worktree_only";
      }
    }

    return {
      config: configPresence,
      reviewMd: reviewMdPresence,
      agentsFiles,
      skills: skillsPresence,
      skillCount,
      mcp: mcpPresence,
      mcpCount,
      configParseError,
      baseRef,
    };
  }

  private countWorktreeSkills(repoPath: string, folders: readonly string[]): number {
    let count = 0;

    for (const folder of folders) {
      const full = join(repoPath, folder);

      if (!existsSync(full)) continue;

      try {
        for (const entry of readdirSync(full, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;

          const manifest = join(full, entry.name, "SKILL.md");

          if (existsSync(manifest) && statSync(manifest).isFile()) count += 1;
        }
      } catch {
        continue;
      }
    }

    return count;
  }

  private async detectConfiguredPlatform(repoPath: string, baseRef: string): Promise<PlatformKind | null> {
    const raw = await this.readGitFile(repoPath, baseRef, ".kerpeten.yml");

    if (raw === null) return null;

    try {
      const parsed = Bun.YAML.parse(raw) as Record<string, unknown> | null;
      const platform = parsed?.platform;

      if (platform === "github" || platform === "gitlab") return platform;

      if (platform !== null && typeof platform === "object" && "kind" in platform) {
        const kind = (platform as { kind?: unknown }).kind;

        if (kind === "github" || kind === "gitlab") return kind;
      }

      return null;
    } catch {
      return null;
    }
  }

  private async git(cwd: string, args: readonly string[]) {
    return this.runner.run(["git", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      env: GIT_ENV_CLEAN,
      timeoutMs: 15_000,
    });
  }
}
