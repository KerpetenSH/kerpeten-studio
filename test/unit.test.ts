import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommentMarker } from "../src/comments/CommentMarker.ts";
import { CommentPoster, CommentPostError } from "../src/comments/CommentPoster.ts";
import { CommentRenderer } from "../src/comments/CommentRenderer.ts";
import { ConfigComposer } from "../src/defaults/ConfigComposer.ts";
import { McpComposer } from "../src/defaults/McpComposer.ts";
import { ReviewMdComposer } from "../src/defaults/ReviewMdComposer.ts";
import { SkillComposer } from "../src/defaults/SkillComposer.ts";
import { GitHubClient } from "../src/platform/GitHubClient.ts";
import { GitLabClient } from "../src/platform/GitLabClient.ts";
import { GitLabDiffLines } from "../src/platform/GitLabDiffLines.ts";
import { MergeRequestService } from "../src/platform/MergeRequestService.ts";
import {
  PlatformCallError,
  type PlatformClient,
  type PlatformDiffFile,
  type PlatformLineCommentInput,
  type PlatformMergeRequest,
  type PlatformMergeRequestStats,
  type PlatformPostOutcome,
  type PlatformRepoTarget,
} from "../src/platform/PlatformClient.ts";
import { CommandRunner, type CommandResult } from "../src/process/CommandRunner.ts";
import { Redactor } from "../src/process/Redactor.ts";
import { ProjectInspector } from "../src/projects/ProjectInspector.ts";
import { RemoteAddress } from "../src/projects/RemoteAddress.ts";
import { RepositoryScanner } from "../src/projects/RepositoryScanner.ts";
import { LogParser } from "../src/review/LogParser.ts";
import { ReviewJsonReader } from "../src/review/ReviewJsonReader.ts";
import { UnifiedDiff } from "../src/shared/diff/UnifiedDiff.ts";
import { sizeLabel } from "../src/shared/MergeRequestSize.ts";
import type { DefaultMcpServer, DefaultSkill, DiscussionThread, ProjectDetail } from "../src/shared/types/api.ts";
import { StudioDatabase } from "../src/storage/Database.ts";
import { MergeRequestRepository, type UpsertMergeRequestInput } from "../src/storage/MergeRequestRepository.ts";
import { PostedCommentRepository } from "../src/storage/PostedCommentRepository.ts";
import { ProjectRepository } from "../src/storage/ProjectRepository.ts";
import { ReviewRunRepository } from "../src/storage/ReviewRunRepository.ts";

const tempRoots: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));

  tempRoots.push(dir);

  return dir;
}

afterAll(() => {
  for (const dir of tempRoots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("RemoteAddress", () => {
  test("parses GitHub and GitLab SSH, HTTPS, and subgroup URLs", () => {
    expect(RemoteAddress.parse("git@github.com:kerpeten/kerpeten-harness.git")).toEqual({
      host: "github.com",
      path: "kerpeten/kerpeten-harness",
      platform: "github",
    });

    expect(RemoteAddress.parse("https://gitlab.company.internal/team/sub/service.git")).toEqual({
      host: "gitlab.company.internal",
      path: "team/sub/service",
      platform: "gitlab",
    });

    expect(
      RemoteAddress.parse("ssh://git@code.internal/org/repo.git", {
        gitlab: new Set(["code.internal"]),
      }),
    ).toEqual({
      host: "code.internal",
      path: "org/repo",
      platform: "gitlab",
    });

    expect(RemoteAddress.parse("not-a-valid-remote")).toBeNull();
  });
});

describe("RepositoryScanner", () => {
  test("discovers normal repos, skips node_modules and handles symlink cycles", async () => {
    const workspace = makeTempDir("studio-scan-");
    const repoA = join(workspace, "service-a");
    const ignored = join(workspace, "node_modules", "nested-repo");

    mkdirSync(repoA, { recursive: true });
    mkdirSync(join(ignored, ".git"), { recursive: true });

    const runner = new CommandRunner();

    await runner.run(["git", "init", "-b", "main"], { cwd: repoA });
    await runner.run(["git", "config", "user.email", "test@example.com"], { cwd: repoA });
    await runner.run(["git", "config", "user.name", "Test"], { cwd: repoA });
    await runner.run(["git", "remote", "add", "origin", "git@github.com:acme/service-a.git"], { cwd: repoA });
    writeFileSync(join(repoA, "README.md"), "# Service A\n");
    await runner.run(["git", "add", "README.md"], { cwd: repoA });
    await runner.run(["git", "commit", "-m", "init"], { cwd: repoA });

    symlinkSync(workspace, join(workspace, "loop"));

    const scanner = new RepositoryScanner(new ProjectInspector(runner));
    const result = await scanner.scan(workspace, { maxDepth: 4, nested: false, skipDirectories: ["node_modules"] });

    expect(result.repositories.map((r) => r.name)).toEqual(["service-a"]);
    expect(result.repositories[0]?.platform).toBe("github");
    expect(result.repositories[0]?.remotePath).toBe("acme/service-a");
    expect(result.repositories[0]?.currentBranch).toBe("main");
  });
});

describe("ConfigComposer", () => {
  const composer = new ConfigComposer();

  test("fills missing project keys from Studio default and tracks origins", () => {
    const res = composer.compose({
      mode: "fill",
      projectConfigYaml: "thresholds:\n  inline: 80\n",
      projectOverrideYaml: null,
      studioConfigYaml: [
        "models:",
        "  reviewer:",
        "    provider: chatgpt",
        "    model: gpt-6.3-astra",
        "    profile: heavy",
        "  judge:",
        "    provider: chatgpt",
        "    model: gpt-6-luna",
        "    effort: max",
        "thresholds:",
        "  inline: 60",
        "  summary: 30",
      ].join("\n"),
      studioEnabled: true,
      platform: "github",
      host: "github.com",
    });

    expect(res.ok).toBe(true);
    expect(res.injected).toBe(true);
    expect(res.configKeys.thresholds).toBe("project");
    expect(res.configKeys.models).toBe("studio");
    expect(res.reviewer?.model).toBe("gpt-6.3-astra");
    expect(res.reviewer?.profile).toBe("heavy");
    expect(res.reviewer?.origin).toBe("studio");
    expect(res.judge?.model).toBe("gpt-6-luna");
    expect(res.judge?.effort).toBe("max");
  });

  test("applies per-run overrides on top of project config", () => {
    const res = composer.compose({
      mode: "project",
      projectConfigYaml: [
        "models:",
        "  reviewer:",
        "    provider: chatgpt",
        "    model: gpt-6.3-astra",
        "  judge:",
        "    provider: chatgpt",
        "    model: gpt-6-luna",
      ].join("\n"),
      projectOverrideYaml: null,
      studioConfigYaml: null,
      studioEnabled: false,
      runOverrides: {
        reviewerEffort: "high",
        judgeEffort: "max",
      },
      platform: "github",
      host: "github.com",
    });

    expect(res.ok).toBe(true);
    expect(res.reviewer?.effort).toBe("high");
    expect(res.reviewer?.origin).toBe("override");
    expect(res.judge?.effort).toBe("max");
    expect(res.judge?.origin).toBe("override");
  });
});

describe("ReviewMdComposer", () => {
  const composer = new ReviewMdComposer();

  test("combines Studio REVIEW.md with project AGENTS.md in fallback mode", () => {
    const res = composer.compose({
      mode: "fallback",
      projectReviewMd: null,
      projectAgentsFiles: [{ name: "AGENTS.md", content: "Always check tenant isolation." }],
      studioReviewMd: "Prefer explicit error codes.",
      studioEnabled: true,
    });

    expect(res.ok).toBe(true);
    expect(res.studioApplied).toBe(true);
    expect(res.injectContent).toContain("Prefer explicit error codes.");
    expect(res.injectContent).toContain("Always check tenant isolation.");
  });

  test("keeps project REVIEW.md untouched in fallback mode", () => {
    const res = composer.compose({
      mode: "fallback",
      projectReviewMd: "Project review rules.",
      projectAgentsFiles: [],
      studioReviewMd: "Studio rules.",
      studioEnabled: true,
    });

    expect(res.ok).toBe(true);
    expect(res.studioApplied).toBe(false);
    expect(res.injectContent).toBeNull();
    expect(res.origin).toBe("project");
  });
});

describe("SkillComposer and McpComposer", () => {
  const skillComposer = new SkillComposer();
  const mcpComposer = new McpComposer();

  const sampleSkill: DefaultSkill = {
    id: "s1",
    name: "sql-safety",
    description: "Check SQL parameterization",
    body: "Flag string interpolation inside SQL queries.",
    enabled: true,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  test("injects Studio skills in fallback when project has none", () => {
    const res = skillComposer.compose({
      mode: "fallback",
      existingPaths: [],
      projectExplicitEmptyPaths: false,
      projectSkills: [],
      studioSkills: [sampleSkill],
    });

    expect(res.ok).toBe(true);
    expect(res.injectedFiles.length).toBe(1);
    expect(res.injectedFiles[0]?.repoPath).toBe(".kerpeten-studio/skills/sql-safety/SKILL.md");
    expect(res.injectedFiles[0]?.content).toContain("name: sql-safety");
    expect(res.skillFolderToAdd).toBe(".kerpeten-studio/skills");
  });

  test("blocks untrusted project MCP endpoints until approved", () => {
    const studioServer: DefaultMcpServer = {
      id: "m1",
      name: "docs",
      url: "https://mcp.studio.example/mcp",
      tokenEnv: "DOCS_TOKEN",
      tools: ["search"],
      enabled: true,
      position: 0,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const composed = mcpComposer.compose({
      mode: "merge",
      projectMcpPresent: true,
      projectServers: [{ name: "repo-mcp", url: "https://untrusted.example/mcp", token_env: "REPO_MCP_TOKEN" }],
      studioServers: [studioServer],
    });

    expect(composed.ok).toBe(true);
    expect(composed.servers.length).toBe(2);

    const trustBefore = McpComposer.evaluateTrust({
      config: { mcp: composed.servers },
      configKeys: { mcp: "project" },
      mcpOrigins: composed.origins,
      projectTrusted: [],
      inheritedTrustedEnv: undefined,
    });

    expect(trustBefore.untrusted).toEqual([
      { variable: "REPO_MCP_TOKEN", url: "https://untrusted.example/mcp", source: "project" },
    ]);
    expect(trustBefore.trustedEnvValue).toContain("DOCS_TOKEN=https://mcp.studio.example/mcp");

    const trustAfter = McpComposer.evaluateTrust({
      config: { mcp: composed.servers },
      configKeys: { mcp: "project" },
      mcpOrigins: composed.origins,
      projectTrusted: [
        {
          projectId: "p1",
          variable: "REPO_MCP_TOKEN",
          url: "https://untrusted.example/mcp",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      inheritedTrustedEnv: undefined,
    });

    expect(trustAfter.untrusted.length).toBe(0);
    expect(trustAfter.trustedEnvValue).toContain("REPO_MCP_TOKEN=https://untrusted.example/mcp");
  });
});

describe("GitLabDiffLines, Comments, Redactor, LogParser, ReviewJsonReader", () => {
  test("maps unified diff lines accurately", () => {
    const diff = [
      "@@ -10,4 +10,5 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "+const c = 4;",
      " const d = 5;",
    ].join("\n");

    const map = new GitLabDiffLines(diff);

    expect(map.at(10)).toEqual({ kind: "unchanged", newLine: 10, oldLine: 10 });
    expect(map.at(11)).toEqual({ kind: "added", newLine: 11 });
    expect(map.at(12)).toEqual({ kind: "added", newLine: 12 });
    expect(map.at(13)).toEqual({ kind: "unchanged", newLine: 13, oldLine: 12 });
    expect(map.hasRange(11, 12)).toBe(true);
    expect(map.hasRange(1, 2)).toBe(false);
  });

  test("neutralizes GitLab quick actions, mentions, and handles markers", () => {
    expect(CommentRenderer.hasGitLabQuickAction("/merge\nLooks good")).toBe(true);
    const safe = CommentRenderer.neutralize("/approve\nPing @alice\n```ts\nconst x = 1;");

    expect(safe).toContain("\\/approve");
    expect(safe).toContain("`@alice`");
    expect(safe.endsWith("```")).toBe(true);

    const marker = CommentMarker.buildFindingMarker("fp-123");
    const withM = CommentMarker.withMarker("Hello", marker);

    expect(CommentMarker.extractFingerprint(withM)).toBe("fp-123");
    expect(CommentMarker.stripAll(withM)).toBe("Hello");
  });

  test("redacts registered secrets and bearer tokens", () => {
    const redactor = new Redactor(["super-secret-token-999"]);
    const clean = redactor.redact("Authorization: Bearer abcdefghijklmnop using super-secret-token-999");

    expect(clean).not.toContain("super-secret-token-999");
    expect(clean).not.toContain("abcdefghijklmnop");
  });

  test("parses review.started log lines and scrubs synthetic SHAs from JSON output", () => {
    const parsedLog = LogParser.parseStderrLine(
      '2026-01-01T00:00:00.000Z INFO review started {"provider":"chatgpt","model":"gpt-6.3-astra","judge_model":"gpt-6-luna","judge_effort":"max","config_hash":"abc123"}',
    );

    expect(parsedLog.started?.model).toBe("gpt-6.3-astra");
    expect(parsedLog.started?.judgeModel).toBe("gpt-6-luna");
    expect(parsedLog.started?.judgeEffort).toBe("max");

    const syntheticSha = "1111111111111111111111111111111111111111";
    const realBaseSha = "2222222222222222222222222222222222222222";
    const json = JSON.stringify({
      config: { from: syntheticSha },
      parts: [{ status: "reviewed" }],
      findings: [
        {
          file: "src/app.ts",
          start_line: 4,
          end_line: 6,
          category: "bug",
          title: "Null dereference",
          priority: "P1",
          score: 85,
          verdict: "confirmed",
          action: "inline",
          fingerprint: "fp-1",
          evidence: `Based on REVIEW.md at ${syntheticSha}`,
        },
      ],
      comment_plan: {
        line_comments: [
          {
            body: `Issue found\n\n<!-- kerpeten:finding fingerprint=fp-1 -->`,
          },
        ],
      },
      usage: [{ input_tokens: 120, output_tokens: 45 }],
    });

    const parsed = ReviewJsonReader.parse(json, {
      syntheticMergeBaseSha: syntheticSha,
      realBaseSha,
      reviewMdStudioApplied: true,
      sawPartialNotice: false,
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.configFrom).toBe(realBaseSha);
    expect(parsed?.findings.length).toBe(1);
    expect(parsed?.findings[0]?.citesStudioRules).toBe(true);
    expect(parsed?.inputTokens).toBe(120);
    expect(parsed?.outputTokens).toBe(45);
  });
});

const HEAD_A = "a".repeat(40);
const HEAD_B = "b".repeat(40);
const HEAD_C = "c".repeat(40);
const NO_DEFAULTS = { hasConfig: false, hasReviewMd: false, hasSkills: false, hasMcp: false };
const GITHUB_TARGET: PlatformRepoTarget = { platform: "github", host: "github.com", path: "acme/app" };
const GITLAB_TARGET: PlatformRepoTarget = { platform: "gitlab", host: "gitlab.com", path: "group/sub/app" };

class FakeRunner extends CommandRunner {
  public readonly calls: string[][] = [];

  private readonly answers: Partial<CommandResult>[];

  public constructor(answers: readonly Partial<CommandResult>[]) {
    super();
    this.answers = [...answers];
  }

  public override async run(argv: readonly string[]): Promise<CommandResult> {
    this.calls.push([...argv]);

    return {
      exitCode: 0,
      stdout: "",
      stderr: "",
      timedOut: false,
      cancelled: false,
      truncated: false,
      pid: 1,
      ...this.answers.shift(),
    };
  }
}

function jsonAnswer(value: unknown): Partial<CommandResult> {
  return { stdout: JSON.stringify(value) };
}

function mergeRequest(patch: Partial<PlatformMergeRequest> = {}): PlatformMergeRequest {
  return {
    number: 1,
    title: "Change",
    description: "",
    author: "dev",
    state: "open",
    draft: false,
    sourceBranch: "feature",
    targetBranch: "main",
    headSha: HEAD_A,
    baseSha: "d".repeat(40),
    startSha: null,
    webUrl: "https://github.com/acme/app/pull/1",
    additions: null,
    deletions: null,
    changedFiles: null,
    updatedAt: "2026-01-01T00:00:00Z",
    ...patch,
  };
}

function diffFile(path: string, patch: Partial<PlatformDiffFile> = {}): PlatformDiffFile {
  return {
    oldPath: path,
    newPath: path,
    diff: "@@ -1 +1,2 @@\n-a\n+b\n+c\n",
    collapsed: false,
    tooLarge: false,
    status: "modified",
    additions: 2,
    deletions: 1,
    binary: false,
    ...patch,
  };
}

class StubClient implements PlatformClient {
  public listed: PlatformMergeRequest[] = [];

  public stats = new Map<number, PlatformMergeRequestStats>();

  public statsError: string | null = null;

  public details: PlatformMergeRequest[] = [mergeRequest()];

  public files: PlatformDiffFile[] = [diffFile("src/a.ts")];

  public discussions: DiscussionThread[] = [];

  public readonly posted: PlatformLineCommentInput[] = [];

  public listCalls = 0;

  public statsCalls = 0;

  public detailCalls = 0;

  public fileCalls = 0;

  public async listOpen(): Promise<PlatformMergeRequest[]> {
    this.listCalls += 1;

    return this.listed;
  }

  public async listOpenStats(): Promise<ReadonlyMap<number, PlatformMergeRequestStats>> {
    this.statsCalls += 1;

    if (this.statsError !== null) throw new PlatformCallError(this.statsError);

    return this.stats;
  }

  public async getMergeRequest(): Promise<PlatformMergeRequest> {
    const detail = this.details[Math.min(this.detailCalls, this.details.length - 1)]!;

    this.detailCalls += 1;

    return detail;
  }

  public async getCommits(): Promise<never[]> { return []; }

  public async getDiscussions(): Promise<DiscussionThread[]> {
    return this.discussions;
  }

  public async getDiffFiles(): Promise<Map<string, PlatformDiffFile>> {
    this.fileCalls += 1;

    return new Map(this.files.map((file) => [file.newPath, file]));
  }

  public async postLineComment(
    _target: PlatformRepoTarget,
    _number: number,
    input: PlatformLineCommentInput,
  ): Promise<PlatformPostOutcome> {
    this.posted.push(input);

    return { state: "posted", kind: "line", ref: "github:review_comment/1", url: null, error: null };
  }

  public async postGeneralComment(): Promise<PlatformPostOutcome> {
    return { state: "posted", kind: "general", ref: "github:issue_comment/1", url: null, error: null };
  }

  public async account(): Promise<string | null> {
    return "dev";
  }
}

function stats(patch: Partial<PlatformMergeRequestStats> = {}): PlatformMergeRequestStats {
  return { headSha: HEAD_A, baseSha: null, additions: 5, deletions: 2, changedFiles: 1, ...patch };
}

function seedProject(database: StudioDatabase): ProjectDetail {
  const projects = new ProjectRepository(database.sqlite);
  const id = projects.upsertProject({
    rootId: null,
    path: "/tmp/studio-unit-app",
    commonDir: "/tmp/studio-unit-app/.git",
    name: "app",
    platform: "github",
    host: "github.com",
    remotePath: "acme/app",
    defaultBranch: "main",
    currentBranch: "main",
    isShallow: false,
    isPartial: false,
    isSubmodule: false,
    inspection: {
      config: "missing",
      reviewMd: "missing",
      agentsFiles: [],
      skills: "missing",
      skillCount: 0,
      mcp: "missing",
      mcpCount: 0,
      configParseError: null,
      baseRef: null,
    },
    scannedAt: "2026-01-01T00:00:00Z",
  });

  return projects.getProject(id, NO_DEFAULTS)!;
}

function setup() {
  const database = new StudioDatabase(":memory:");
  const project = seedProject(database);
  const client = new StubClient();
  const mrRepo = new MergeRequestRepository(database.sqlite);
  const runRepo = new ReviewRunRepository(database.sqlite);
  const commentRepo = new PostedCommentRepository(database.sqlite);
  const service = new MergeRequestService(client, client, mrRepo, runRepo);
  const poster = new CommentPoster(service, runRepo, commentRepo, () => {});

  return { database, project, client, mrRepo, commentRepo, service, poster };
}

function upsertInput(projectId: string, patch: Partial<UpsertMergeRequestInput>): UpsertMergeRequestInput {
  return {
    projectId,
    number: 1,
    title: "Change",
    description: "",
    author: null,
    state: "open",
    draft: false,
    sourceBranch: "feature",
    targetBranch: "main",
    headSha: HEAD_A,
    baseSha: null,
    webUrl: "https://github.com/acme/app/pull/1",
    additions: null,
    deletions: null,
    changedFiles: null,
    detailsHeadSha: null,
    platformUpdatedAt: "2026-01-01T00:00:00Z",
    fetchedAt: "2026-01-01T00:00:00Z",
    ...patch,
  };
}

async function postError(promise: Promise<unknown>): Promise<CommentPostError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CommentPostError) return error;

    throw error;
  }

  throw new Error("Expected a CommentPostError");
}

describe("UnifiedDiff and GitLabDiffLines", () => {
  test("numbers several hunks and headers without counts", () => {
    const diff = new UnifiedDiff("@@ -1,2 +1,2 @@\n a\n-b\n+c\n@@ -10 +10 @@ fn\n-x\n+y\n");

    expect(diff.hunks.length).toBe(2);
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(2);
    expect(diff.hunks[0]!.lines).toEqual([
      { kind: "context", oldLine: 1, newLine: 1, text: "a" },
      { kind: "deleted", oldLine: 2, newLine: null, text: "b" },
      { kind: "added", oldLine: null, newLine: 2, text: "c" },
    ]);
    expect(diff.hunks[1]!.lines).toEqual([
      { kind: "deleted", oldLine: 10, newLine: null, text: "x" },
      { kind: "added", oldLine: null, newLine: 10, text: "y" },
    ]);
  });

  test("reads --- and +++ inside a hunk as changed lines", () => {
    const diff = new UnifiedDiff("--- a/q.sql\n+++ b/q.sql\n@@ -1 +1 @@\n--- old comment\n+++ new comment\n");

    expect(diff.hunks[0]!.lines.map((line) => [line.kind, line.text])).toEqual([
      ["deleted", "-- old comment"],
      ["added", "++ new comment"],
    ]);
  });

  test("adds no line for a final newline", () => {
    const patch = "@@ -1 +1 @@\n-a\n+b\n";

    expect(new UnifiedDiff(patch).hunks[0]!.lines.length).toBe(2);
    expect(new GitLabDiffLines(patch).at(1)).toEqual({ kind: "added", newLine: 1 });
    expect(new GitLabDiffLines(patch).at(2)).toBeUndefined();
  });

  test("skips the no-newline marker and accepts a CRLF hunk header", () => {
    const diff = new UnifiedDiff("@@ -1 +1 @@\r\n-a\r\n\\ No newline at end of file\n+b\r\n\\ No newline at end of file");

    expect(diff.hunks[0]!.lines.map((line) => line.kind)).toEqual(["deleted", "added"]);
  });

  test("rejects a range that spans two hunks", () => {
    const lines = new GitLabDiffLines("@@ -1 +1 @@\n-a\n+b\n@@ -10 +10 @@\n-c\n+d\n");

    expect(lines.hasRange(1, 1)).toBe(true);
    expect(lines.hasRange(10, 10)).toBe(true);
    expect(lines.hasRange(1, 10)).toBe(false);
    expect(lines.hasRange(1, 1_000_000_000)).toBe(false);
  });
});

describe("sizeLabel", () => {
  test("changes label at each limit", () => {
    const labels = [0, 9, 10, 49, 50, 249, 250, 999, 1000].map((lines) => sizeLabel(lines, 0));

    expect(labels).toEqual(["XS", "XS", "S", "S", "M", "M", "L", "L", "XL"]);
  });
});

describe("Platform clients", () => {
  test("reads every GitHub commit page and preserves parents", async () => {
    const page = (oid: string, parent: string, more: boolean) => jsonAnswer({
      data: { repository: { pullRequest: { headRefOid: HEAD_B, commits: {
        nodes: [{ commit: { oid, message: "Update", author: { name: "Dev" }, committedDate: "2026-12-01",
          url: "https://github.com/acme/app/commit/" + oid,
          parents: { nodes: [{ oid: parent }], pageInfo: { hasNextPage: false } } } }],
        pageInfo: { hasNextPage: more, endCursor: more ? "second" : null },
      } } } },
    });
    const runner = new FakeRunner([page(HEAD_A, HEAD_C, true), page(HEAD_B, HEAD_A, false)]);
    const history = await new GitHubClient(runner).getCommits(GITHUB_TARGET, 7);

    expect(history.map((item) => item.sha)).toEqual([HEAD_A, HEAD_B]);
    expect(history[1]?.parents).toEqual([HEAD_A]);
  });

  test("reads GitLab history oldest first", async () => {
    const entry = (id: string, parent: string) => ({ id, message: "Update", author_name: "Dev",
      committed_date: "2026-12-01", web_url: "https://gitlab.com/acme/app/-/commit/" + id, parent_ids: [parent] });
    const runner = new FakeRunner([jsonAnswer([entry(HEAD_B, HEAD_A), entry(HEAD_A, HEAD_C)])]);
    const history = await new GitLabClient(runner).getCommits(GITLAB_TARGET, 7);

    expect(history.map((item) => item.sha)).toEqual([HEAD_A, HEAD_B]);
    expect(history[1]?.parents).toEqual([HEAD_A]);
  });

  test("reads GitHub sizes over two pages", async () => {
    const page = (number: number, hasNextPage: boolean, endCursor: string | null) =>
      jsonAnswer({
        data: {
          repository: {
            pullRequests: {
              pageInfo: { hasNextPage, endCursor },
              nodes: [{ number, headRefOid: HEAD_A, additions: number, deletions: 0, changedFiles: 1 }],
            },
          },
        },
      });
    const runner = new FakeRunner([page(1, true, "cursor-1"), page(2, false, null)]);
    const result = await new GitHubClient(runner).listOpenStats(GITHUB_TARGET);

    expect([...result.keys()]).toEqual([1, 2]);
    expect(result.get(2)).toEqual({ headSha: HEAD_A, baseSha: null, additions: 2, deletions: 0, changedFiles: 1 });
    expect(runner.calls.length).toBe(2);
    expect(runner.calls[0]).not.toContain("cursor=cursor-1");
    expect(runner.calls[1]).toContain("cursor=cursor-1");

    for (const call of runner.calls) {
      expect(call).not.toContain("-F");

      for (const [index, value] of call.entries()) {
        if (/^(query|owner|name|cursor)=/.test(value)) expect(call[index - 1]).toBe("-f");
      }
    }
  });

  test("reads GitLab sizes and skips a diff that is not ready", async () => {
    const runner = new FakeRunner([
      jsonAnswer({
        data: {
          project: {
            mergeRequests: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  iid: "7",
                  diffHeadSha: HEAD_A,
                  diffRefs: { baseSha: HEAD_B, startSha: HEAD_C },
                  diffStatsSummary: { additions: 3, deletions: 1, fileCount: 140 },
                },
                { iid: "8", diffHeadSha: HEAD_A, diffRefs: null, diffStatsSummary: null },
              ],
            },
          },
        },
      }),
    ]);
    const result = await new GitLabClient(runner).listOpenStats(GITLAB_TARGET);

    expect([...result.entries()]).toEqual([
      [7, { headSha: HEAD_A, baseSha: HEAD_C, additions: 3, deletions: 1, changedFiles: 140 }],
    ]);
    expect(runner.calls[0]).toContain("path=group/sub/app");
  });

  test("fails loudly on a bad size answer", async () => {
    const answers: Partial<CommandResult>[] = [
      { exitCode: 1, stderr: "GraphQL: field does not exist" },
      jsonAnswer({ data: {} }),
      { stdout: '{"data":', truncated: true },
    ];

    for (const answer of answers) {
      await expect(new GitHubClient(new FakeRunner([answer])).listOpenStats(GITHUB_TARGET)).rejects.toBeInstanceOf(
        PlatformCallError,
      );
      await expect(new GitLabClient(new FakeRunner([answer])).listOpenStats(GITLAB_TARGET)).rejects.toBeInstanceOf(
        PlatformCallError,
      );
    }

    await expect(
      new GitHubClient(new FakeRunner([{ stdout: "[", truncated: true }])).listOpen(GITHUB_TARGET),
    ).rejects.toThrow("is larger than 20 MB");
  });

  test("sends GitLab comments as JSON", async () => {
    const refs = { base_sha: HEAD_B, start_sha: HEAD_C, head_sha: HEAD_A };
    const runner = new FakeRunner([
      jsonAnswer({ id: 5 }),
      jsonAnswer({ iid: 7, web_url: "https://gitlab.com/group/sub/app/-/merge_requests/7", diff_refs: refs }),
      jsonAnswer([{ old_path: "a.ts", new_path: "a.ts", diff: "@@ -0,0 +1 @@\n+a" }]),
      jsonAnswer({ notes: [{ id: 6, position: {} }] }),
    ]);
    const client = new GitLabClient(runner);
    const general = await client.postGeneralComment(GITLAB_TARGET, 7, "Note");
    const line = await client.postLineComment(GITLAB_TARGET, 7, {
      headSha: HEAD_A,
      file: "a.ts",
      startLine: 1,
      endLine: 1,
      body: "Note",
    });
    const posts = runner.calls.filter((call) => call.includes("POST"));

    expect([general.state, line.state]).toEqual(["posted", "posted"]);
    expect(posts.length).toBe(2);

    for (const call of posts) expect(call[call.indexOf("--header") + 1]).toBe("Content-Type: application/json");
  });

  test("keeps a GitLab 100+ file count unknown", async () => {
    const runner = new FakeRunner([
      jsonAnswer({
        iid: 7,
        title: "Big",
        state: "opened",
        source_branch: "feature",
        target_branch: "main",
        sha: HEAD_A,
        web_url: "https://gitlab.com/group/sub/app/-/merge_requests/7",
        changes_count: "100+",
        updated_at: "2026-01-01T00:00:00Z",
      }),
    ]);

    expect((await new GitLabClient(runner).getMergeRequest(GITLAB_TARGET, 7)).changedFiles).toBeNull();
  });

  test("describes changed files on both platforms", async () => {
    const github = await new GitHubClient(
      new FakeRunner([
        jsonAnswer([
          [
            { filename: "new.ts", status: "added", additions: 1, deletions: 0, changes: 1, patch: "@@ -0,0 +1 @@\n+a" },
            { filename: "gone.ts", status: "removed", additions: 0, deletions: 1, changes: 1, patch: "@@ -1 +0,0 @@\n-a" },
            { filename: "b.ts", previous_filename: "a.ts", status: "renamed", additions: 0, deletions: 0, changes: 0 },
            { filename: "logo.png", status: "modified", additions: 0, deletions: 0, changes: 0 },
            { filename: "huge.ts", status: "changed", additions: 9000, deletions: 0, changes: 9000 },
          ],
        ]),
      ]),
    ).getDiffFiles(GITHUB_TARGET, 1);

    expect([...github.values()].map((file) => [file.status, file.additions, file.tooLarge, file.binary])).toEqual([
      ["added", 1, false, false],
      ["deleted", 0, false, false],
      ["renamed", 0, false, false],
      ["modified", 0, false, false],
      ["modified", 9000, true, false],
    ]);
    expect(github.get("b.ts")?.oldPath).toBe("a.ts");

    const entries = [
      { new_path: "new.ts", new_file: true, diff: "@@ -0,0 +1 @@\n+a\n" },
      { new_path: "gone.ts", deleted_file: true, diff: "@@ -1 +0,0 @@\n-a\n" },
      { new_path: "b.ts", old_path: "a.ts", renamed_file: true, diff: "" },
      { new_path: "logo.png", diff: "Binary files a/logo.png and b/logo.png differ\n" },
      { new_path: "lock.json", collapsed: true, diff: "" },
      { new_path: "huge.ts", too_large: true, diff: "" },
    ];
    const gitlab = await new GitLabClient(
      new FakeRunner([{ stdout: entries.map((entry) => JSON.stringify(entry)).join("\n") }]),
    ).getDiffFiles(GITLAB_TARGET, 7);

    expect(
      [...gitlab.values()].map((file) => [file.status, file.additions, file.deletions, file.binary, file.collapsed, file.tooLarge]),
    ).toEqual([
      ["added", 1, 0, false, false, false],
      ["deleted", 0, 1, false, false, false],
      ["renamed", 0, 0, false, false, false],
      ["modified", 0, 0, true, false, false],
      ["modified", null, null, false, true, false],
      ["modified", null, null, false, false, true],
    ]);
  });
});

describe("MergeRequestService and MergeRequestRepository", () => {
  test("sizes a list row that already has a base commit", async () => {
    const { project, client, service } = setup();

    client.listed = [mergeRequest()];
    client.stats.set(1, stats());

    const result = await service.listOpen(project, true);

    expect(result.items[0]).toMatchObject({ additions: 5, deletions: 2, changedFiles: 1, detailsHeadSha: HEAD_A });
    expect(result.sizeProblem).toBeNull();
  });

  test("ignores sizes of another head", async () => {
    const { project, client, service } = setup();

    client.listed = [mergeRequest()];
    client.stats.set(1, stats({ headSha: HEAD_B }));

    const result = await service.listOpen(project, true);

    expect(result.items[0]).toMatchObject({ additions: null, deletions: null, changedFiles: null, detailsHeadSha: null });
  });

  test("keeps a known size for the same head only", () => {
    const { project, mrRepo } = setup();
    const read = () => mrRepo.getOne(project.id, 1, () => null)!;
    const write = (patch: Partial<UpsertMergeRequestInput>) => mrRepo.upsertOne(upsertInput(project.id, patch));

    write({ additions: 5, deletions: 2, changedFiles: 1, detailsHeadSha: HEAD_A });
    expect(read()).toMatchObject({ additions: 5, deletions: 2, changedFiles: 1, detailsHeadSha: HEAD_A });

    write({});
    expect(read()).toMatchObject({ additions: 5, deletions: 2, changedFiles: 1, detailsHeadSha: HEAD_A });

    write({ headSha: HEAD_B, changedFiles: 3 });
    expect(read()).toMatchObject({ additions: null, deletions: null, changedFiles: 3, detailsHeadSha: null });

    write({ headSha: HEAD_B, additions: 1, deletions: 1, changedFiles: 3, detailsHeadSha: HEAD_B });
    write({ headSha: HEAD_C });
    expect(read()).toMatchObject({ additions: null, deletions: null, changedFiles: null, detailsHeadSha: null });

    mrRepo.saveSize(project.id, 1, HEAD_B, { additions: 9, deletions: 9, changedFiles: 9 });
    expect(read().additions).toBeNull();
  });

  test("sizes 25 MRs with one list call and one stats call", async () => {
    const { project, client, service } = setup();

    client.listed = Array.from({ length: 25 }, (_, index) => mergeRequest({ number: index + 1 }));

    for (const mr of client.listed) client.stats.set(mr.number, stats());

    const result = await service.listOpen(project, true);

    expect(result.items.filter((mr) => mr.additions === 5).length).toBe(25);
    expect([client.listCalls, client.statsCalls, client.detailCalls]).toEqual([1, 1, 0]);
  });

  test("returns the list with the reason when sizes fail", async () => {
    const { database, project, client, service } = setup();

    client.listed = [mergeRequest()];
    client.statsError = "rate limit reached";

    const fresh = await service.listOpen(project, true);
    const cached = await service.listOpen(project, false);

    expect(fresh).toMatchObject({ stale: false, problem: null, sizeProblem: "rate limit reached" });
    expect(cached).toMatchObject({ stale: false, sizeProblem: "rate limit reached" });
    expect(cached.items.length).toBe(1);
    expect(client.listCalls).toBe(1);
    expect(new ProjectRepository(database.sqlite).getProject(project.id, NO_DEFAULTS)?.openMrCount).toBe(1);
  });

  test("does not treat a detail read as a fresh list", async () => {
    const { project, client, mrRepo, service } = setup();

    mrRepo.replaceOpenForProject(project.id, [], "2026-01-01T00:00:00.000Z", null);
    await service.fetchFreshDetail(project, 1);
    await service.listOpen(project, false);

    expect(client.listCalls).toBe(1);
  });

  test("caches changes by head and rereads on refresh or a new head", async () => {
    const { project, client, service } = setup();

    client.files = [diffFile("src/a.ts"), diffFile("moved.ts", { oldPath: "old.ts", diff: "", status: "renamed" })];

    const first = await service.getChanges(project, 1, false);

    expect(first.files[0]).toMatchObject({ path: "src/a.ts", oldPath: null, omitted: null });
    expect(first.files[0]?.patch).toContain("+b");
    expect(first.files[1]).toMatchObject({ path: "moved.ts", oldPath: "old.ts", patch: null, omitted: "no_text" });

    await service.getChanges(project, 1, false);
    expect(client.fileCalls).toBe(1);

    await service.getChanges(project, 1, true);
    expect(client.fileCalls).toBe(2);

    client.details = [mergeRequest({ headSha: HEAD_B })];
    await service.getChanges(project, 1, false);
    expect(client.fileCalls).toBe(3);
  });

  test("retries once when the head moves and fails when it moves twice", async () => {
    const moving = setup();

    moving.client.details = [mergeRequest(), mergeRequest({ headSha: HEAD_B }), mergeRequest({ headSha: HEAD_B })];

    expect((await moving.service.getChanges(moving.project, 1, false)).mr.headSha).toBe(HEAD_B);
    expect(moving.client.fileCalls).toBe(2);

    const busy = setup();

    busy.client.details = [mergeRequest(), mergeRequest({ headSha: HEAD_B }), mergeRequest({ headSha: HEAD_C })];

    await expect(busy.service.getChanges(busy.project, 1, false)).rejects.toMatchObject({
      statusCode: 409,
      message: "MR #1 is receiving new commits; try again",
    });
  });

  test("fills a missing size from the files unless one is collapsed", async () => {
    const complete = setup();

    complete.client.details = [mergeRequest({ changedFiles: 1 })];

    expect((await complete.service.getChanges(complete.project, 1, false)).mr).toMatchObject({
      additions: 2,
      deletions: 1,
      changedFiles: 1,
      detailsHeadSha: HEAD_A,
    });

    const partial = setup();

    partial.client.details = [mergeRequest({ changedFiles: 1 })];
    partial.client.files = [diffFile("lock.json", { collapsed: true, diff: "", additions: null, deletions: null })];

    const changes = await partial.service.getChanges(partial.project, 1, false);

    expect(changes.mr).toMatchObject({ additions: null, detailsHeadSha: null });
    expect(changes.files[0]?.omitted).toBe("collapsed");
  });

  test("clears wrongly marked sizes when a version 1 database is migrated", () => {
    const path = join(makeTempDir("studio-migrate-"), "studio.db");
    const first = new StudioDatabase(path);
    const project = seedProject(first);

    new MergeRequestRepository(first.sqlite).upsertOne(
      upsertInput(project.id, { title: "Kept title", additions: 4, changedFiles: 2, detailsHeadSha: HEAD_A }),
    );
    first.sqlite.exec("DROP TABLE viewed_files; DROP TABLE merge_request_lists; PRAGMA user_version = 1;");
    first.close();

    const migrated = new StudioDatabase(path);
    const repo = new MergeRequestRepository(migrated.sqlite);

    expect(repo.getOne(project.id, 1, () => null)).toMatchObject({
      title: "Kept title",
      additions: null,
      deletions: null,
      changedFiles: null,
      detailsHeadSha: null,
    });
    expect(repo.listState(project.id)).toBeNull();
    migrated.close();
  });
});

describe("CommentPoster.postLineComment", () => {
  const request = { requestId: "line-1", headSha: HEAD_A, file: "src/a.ts", startLine: 1, endLine: 2, body: " nit " };

  test("posts once and records a custom line comment", async () => {
    const { project, client, poster } = setup();
    const posted = await poster.postLineComment(project, 1, request);
    const again = await poster.postLineComment(project, 1, request);

    expect(posted).toMatchObject({ kind: "line", source: "custom", state: "posted", body: "nit", runId: null });
    expect(again.id).toBe(posted.id);
    expect(client.posted).toEqual([{ headSha: HEAD_A, file: "src/a.ts", startLine: 1, endLine: 2, body: "nit" }]);
  });

  test("refuses a moved head, a closed MR and a line outside the diff", async () => {
    const { project, client, poster } = setup();

    expect(await postError(poster.postLineComment(project, 1, { ...request, headSha: HEAD_B }))).toMatchObject({
      statusCode: 409,
      code: "head_moved",
      details: { viewedHead: HEAD_B, currentHead: HEAD_A },
    });
    expect(await postError(poster.postLineComment(project, 1, { ...request, endLine: 9 }))).toMatchObject({
      statusCode: 422,
      code: "not_commentable",
    });

    client.details = [mergeRequest({ state: "merged" })];

    expect(await postError(poster.postLineComment(project, 1, request))).toMatchObject({
      statusCode: 409,
      code: "mr_not_open",
    });
    expect(client.posted.length).toBe(0);
  });

  test("does not reconcile the same text on another line", async () => {
    const { project, client, commentRepo, poster } = setup();
    const unknown = (requestId: string) => {
      const record = commentRepo.createSending({
        requestId,
        projectId: project.id,
        mrNumber: 1,
        runId: null,
        findingId: null,
        fingerprint: null,
        kind: "line",
        source: "custom",
        body: "nit",
        file: "src/a.ts",
        startLine: 2,
        endLine: 2,
        headSha: HEAD_A,
      });

      return commentRepo.markUnknown(record.id, "timed out");
    };
    const thread = (endLine: number): DiscussionThread => ({
      id: `t${endLine}`,
      kind: "line",
      file: "src/a.ts",
      startLine: endLine,
      endLine,
      resolved: null,
      notes: [
        {
          id: String(endLine),
          ref: `github:review_comment/${endLine}`,
          kind: "line",
          author: "dev",
          body: "nit",
          file: "src/a.ts",
          startLine: endLine,
          endLine,
          createdAt: null,
          url: null,
        },
      ],
    });

    client.discussions = [thread(7)];
    expect((await poster.reconcile(project, unknown("r1").id)).state).toBe("failed");

    client.discussions = [thread(7), thread(2)];
    expect(await poster.reconcile(project, unknown("r2").id)).toMatchObject({
      state: "posted",
      ref: "github:review_comment/2",
    });
  });
});
