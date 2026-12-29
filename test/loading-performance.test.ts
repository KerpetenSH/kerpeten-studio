import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Doctor } from "../src/app/Doctor.ts";
import { InstanceLock } from "../src/app/InstanceLock.ts";
import { CommentPoster } from "../src/comments/CommentPoster.ts";
import { ConfigValidator } from "../src/defaults/ConfigValidator.ts";
import { EffectiveSetupResolver } from "../src/defaults/EffectiveSetupResolver.ts";
import { MergeRequestService } from "../src/platform/MergeRequestService.ts";
import type {
  PlatformClient,
  PlatformDiffFile,
  PlatformLineCommentInput,
  PlatformMergeRequest,
  PlatformMergeRequestStats,
  PlatformPostOutcome,
  PlatformRepoTarget,
} from "../src/platform/PlatformClient.ts";
import { CommandRunner, type CommandResult } from "../src/process/CommandRunner.ts";
import { ProjectInspector } from "../src/projects/ProjectInspector.ts";
import { RepositoryScanner } from "../src/projects/RepositoryScanner.ts";
import { KerpetenCli } from "../src/review/KerpetenCli.ts";
import { RepositoryCache } from "../src/review/RepositoryCache.ts";
import { ReviewRunner } from "../src/review/ReviewRunner.ts";
import { RunRepository } from "../src/review/RunRepository.ts";
import { SnippetReader } from "../src/review/SnippetReader.ts";
import { EventHub } from "../src/server/EventHub.ts";
import { HttpServer } from "../src/server/HttpServer.ts";
import { StaticAssets } from "../src/server/StaticAssets.ts";
import type {
  CachedDiscussions,
  DefaultsBundle,
  DiscussionThread,
  LogLine,
  MergeRequestChanges,
  MergeRequestList,
  MergeRequestRecord,
  MrCommit,
  ProjectDetail,
  ProjectSummary,
  ReviewRunDetail,
  ReviewRunSummary,
  RootRecord,
  SecretInfo,
  StudioSettings,
  SystemStatus,
} from "../src/shared/types/api.ts";
import { StudioDatabase } from "../src/storage/Database.ts";
import { DefaultsRepository } from "../src/storage/DefaultsRepository.ts";
import { MergeRequestRepository } from "../src/storage/MergeRequestRepository.ts";
import { PostedCommentRepository } from "../src/storage/PostedCommentRepository.ts";
import { ProjectRepository } from "../src/storage/ProjectRepository.ts";
import { ReviewRunRepository } from "../src/storage/ReviewRunRepository.ts";
import { SecretStore } from "../src/storage/SecretStore.ts";
import { SettingsRepository } from "../src/storage/SettingsRepository.ts";
import { StudioLoader, type StudioLoaderApi } from "../src/ui/core/loader.ts";
import { Store } from "../src/ui/core/store.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));

  tempDirs.push(dir);

  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const HEAD_A = "a".repeat(40);
const HEAD_B = "b".repeat(40);
const HEAD_C = "c".repeat(40);
const BASE_A = "d".repeat(40);
const NO_DEFAULTS = { hasConfig: false, hasReviewMd: false, hasSkills: false, hasMcp: false };

class MockToolRunner extends CommandRunner {
  public readonly calls: string[][] = [];

  public delayMs = 20;

  public kerpetenVersion = "0.17.0";

  public override async run(argv: readonly string[]): Promise<CommandResult> {
    this.calls.push([...argv]);

    if (this.delayMs > 0) await sleep(this.delayMs);

    const joined = argv.join(" ");

    if (joined.includes("--version") && joined.includes("kerpeten")) {
      return this.ok(`${this.kerpetenVersion}\n`);
    }

    if (joined.includes("auth status") && joined.includes("kerpeten")) {
      return this.ok("Signed in as dev\n");
    }

    if (argv[0] === "gh" && argv[1] === "auth") {
      return this.ok("Logged in to github.com account dev (keyring)\n");
    }

    if (argv[0] === "glab" && argv[1] === "auth") {
      return this.ok("Logged in to gitlab.example as dev\n");
    }

    if (argv[0] === "ldconfig") {
      return this.ok("libgtk-3.so.0\nlibwebkit2gtk-4.1.so.0\n");
    }

    return this.ok("2.0.0\n");
  }

  private ok(stdout: string): CommandResult {
    return {
      exitCode: 0,
      stdout,
      stderr: "",
      timedOut: false,
      cancelled: false,
      truncated: false,
      pid: 1,
    };
  }
}

function makeMr(patch: Partial<PlatformMergeRequest> = {}): PlatformMergeRequest {
  return {
    number: 1,
    title: "Speed up loading",
    description: "Details",
    author: "dev",
    state: "open",
    draft: false,
    sourceBranch: "feat/fast",
    targetBranch: "main",
    headSha: HEAD_A,
    baseSha: BASE_A,
    startSha: BASE_A,
    webUrl: "https://github.com/acme/app/pull/1",
    additions: null,
    deletions: null,
    changedFiles: 1,
    updatedAt: "2026-12-29T10:00:00Z",
    ...patch,
  };
}

function makeDiff(path: string, patch: Partial<PlatformDiffFile> = {}): PlatformDiffFile {
  return {
    oldPath: path,
    newPath: path,
    diff: "@@ -1 +1,2 @@\n-old\n+new\n+more\n",
    collapsed: false,
    tooLarge: false,
    status: "modified",
    additions: 2,
    deletions: 1,
    binary: false,
    ...patch,
  };
}

class DelayedStubClient implements PlatformClient {
  public delayMs = 25;

  public listed: PlatformMergeRequest[] = [makeMr()];

  public stats = new Map<number, PlatformMergeRequestStats>([
    [1, { headSha: HEAD_A, baseSha: BASE_A, additions: 2, deletions: 1, changedFiles: 1 }],
  ]);

  public details: PlatformMergeRequest[] = [makeMr()];

  public files: PlatformDiffFile[] = [makeDiff("src/app.ts")];

  public discussions: DiscussionThread[] = [
    {
      id: "t1",
      kind: "general",
      file: null,
      startLine: null,
      endLine: null,
      resolved: false,
      notes: [
        {
          id: "n1",
          ref: "github:issue_comment/1",
          kind: "general",
          author: "reviewer",
          body: "Initial comment",
          file: null,
          startLine: null,
          endLine: null,
          createdAt: "2026-12-29T10:00:00Z",
          url: null,
        },
      ],
    },
  ];

  public listCalls = 0;

  public statsCalls = 0;

  public detailCalls = 0;

  public fileCalls = 0;

  public discussionCalls = 0;

  public async listOpen(): Promise<PlatformMergeRequest[]> {
    this.listCalls += 1;
    await sleep(this.delayMs);

    return this.listed;
  }

  public async listOpenStats(): Promise<ReadonlyMap<number, PlatformMergeRequestStats>> {
    this.statsCalls += 1;
    await sleep(this.delayMs);

    return this.stats;
  }

  public async getMergeRequest(): Promise<PlatformMergeRequest> {
    const index = Math.min(this.detailCalls, this.details.length - 1);

    this.detailCalls += 1;
    await sleep(this.delayMs);

    return this.details[index]!;
  }

  public async getCommits(): Promise<MrCommit[]> {
    return [];
  }

  public async getDiscussions(): Promise<DiscussionThread[]> {
    this.discussionCalls += 1;
    await sleep(this.delayMs);

    return this.discussions;
  }

  public async getDiffFiles(): Promise<Map<string, PlatformDiffFile>> {
    this.fileCalls += 1;
    await sleep(this.delayMs);

    return new Map(this.files.map((file) => [file.newPath, file]));
  }

  public async postLineComment(
    _target: PlatformRepoTarget,
    _number: number,
    _input: PlatformLineCommentInput,
  ): Promise<PlatformPostOutcome> {
    return { state: "posted", kind: "line", ref: "github:review_comment/10", url: null, error: null };
  }

  public async postGeneralComment(): Promise<PlatformPostOutcome> {
    return { state: "posted", kind: "general", ref: "github:issue_comment/10", url: null, error: null };
  }

  public async account(): Promise<string | null> {
    return "dev";
  }
}

function seedProject(db: StudioDatabase, name = "app"): ProjectDetail {
  const projectRepo = new ProjectRepository(db.sqlite);
  const id = projectRepo.upsertProject({
    rootId: null,
    path: `/tmp/${name}`,
    commonDir: `/tmp/${name}/.git`,
    name,
    platform: "github",
    host: "github.com",
    remotePath: `acme/${name}`,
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
      baseRef: BASE_A,
    },
    scannedAt: "2026-12-29T09:00:00Z",
  });

  return projectRepo.getProject(id, NO_DEFAULTS)!;
}

describe("Doctor and KerpetenCli caching", () => {
  test("resolves kerpeten once per inspect, coalesces concurrent calls, and caches knownHosts", async () => {
    const db = new StudioDatabase(":memory:");
    const settings = new SettingsRepository(db.sqlite);
    const runner = new MockToolRunner();
    const cli = new KerpetenCli(runner, settings);
    const doctor = new Doctor(runner, cli, "0.1.0");

    const [first, second] = await Promise.all([doctor.inspect(false), doctor.inspect(false)]);

    expect(first.accounts.chatgpt.loggedIn).toBe(true);
    expect(second).toEqual(first);

    const kerpetenVersionCalls = runner.calls.filter(
      (argv) => argv.join(" ").includes("kerpeten") && argv.includes("--version"),
    );

    expect(kerpetenVersionCalls.length).toBe(1);

    const callsAfterFirst = runner.calls.length;
    const hosts = await doctor.knownHosts();

    expect(hosts.github.has("github.com")).toBe(true);
    expect(hosts.gitlab.has("gitlab.example")).toBe(true);
    expect(runner.calls.length).toBe(callsAfterFirst);

    await doctor.inspect(false);
    expect(runner.calls.length).toBe(callsAfterFirst);

    await doctor.inspect(true);
    expect(runner.calls.length).toBeGreaterThan(callsAfterFirst);

    db.close();
  });

  test("invalidates KerpetenCli cache when kerpetenBin setting changes", async () => {
    const db = new StudioDatabase(":memory:");
    const settings = new SettingsRepository(db.sqlite);
    const runner = new MockToolRunner();
    const cli = new KerpetenCli(runner, settings);

    await cli.resolve();
    const countAfterFirst = runner.calls.length;

    await cli.resolve();
    expect(runner.calls.length).toBe(countAfterFirst);

    settings.patch({ kerpetenBin: "/custom/kerpeten" });
    await cli.resolve();
    expect(runner.calls.length).toBeGreaterThan(countAfterFirst);

    db.close();
  });
});

describe("MergeRequestService caching, coalescing, and SHA safety", () => {
  test("coalesces concurrent listOpen calls and reports cached staleness honestly", async () => {
    const db = new StudioDatabase(":memory:");
    const project = seedProject(db);
    const client = new DelayedStubClient();
    const mrRepo = new MergeRequestRepository(db.sqlite);
    const runRepo = new ReviewRunRepository(db.sqlite);
    const service = new MergeRequestService(client, client, mrRepo, runRepo);

    expect(service.getCachedOpen(project)).toMatchObject({ items: [], fetchedAt: null, stale: true });

    const [a, b] = await Promise.all([service.listOpen(project, false), service.listOpen(project, false)]);

    expect(client.listCalls).toBe(1);
    expect(client.statsCalls).toBe(1);
    expect(a.items.length).toBe(1);
    expect(b.items.length).toBe(1);
    expect(service.getCachedOpen(project)).toMatchObject({ stale: false });

    mrRepo.replaceOpenForProject(project.id, [], "2026-01-01T00:00:00.000Z", null);
    expect(service.getCachedOpen(project)).toMatchObject({
      fetchedAt: "2026-01-01T00:00:00.000Z",
      stale: true,
    });
    expect(client.listCalls).toBe(1);

    db.close();
  });

  test("uses recent known head to avoid extra pre-check detail call while preserving SHA verification", async () => {
    const db = new StudioDatabase(":memory:");
    const project = seedProject(db);
    const client = new DelayedStubClient();
    const mrRepo = new MergeRequestRepository(db.sqlite);
    const runRepo = new ReviewRunRepository(db.sqlite);
    const service = new MergeRequestService(client, client, mrRepo, runRepo);

    await service.listOpen(project, true);
    expect(client.detailCalls).toBe(0);

    const first = await service.getChanges(project, 1, false);

    expect(first.mr.headSha).toBe(HEAD_A);
    expect(first.stale).toBe(false);
    expect(client.fileCalls).toBe(1);
    expect(client.detailCalls).toBe(1);

    db.close();
  });

  test("detects moved head on anchored getChanges and retries or rejects with 409", async () => {
    const db = new StudioDatabase(":memory:");
    const project = seedProject(db);
    const client = new DelayedStubClient();
    const mrRepo = new MergeRequestRepository(db.sqlite);
    const runRepo = new ReviewRunRepository(db.sqlite);
    const service = new MergeRequestService(client, client, mrRepo, runRepo);

    await service.listOpen(project, true);
    client.details = [makeMr({ headSha: HEAD_B }), makeMr({ headSha: HEAD_B })];

    const moved = await service.getChanges(project, 1, false);

    expect(moved.mr.headSha).toBe(HEAD_B);
    expect(client.fileCalls).toBe(2);
    expect(client.detailCalls).toBe(2);

    const busyDb = new StudioDatabase(":memory:");
    const busyProject = seedProject(busyDb, "busy");
    const busyClient = new DelayedStubClient();
    const busyMrRepo = new MergeRequestRepository(busyDb.sqlite);
    const busyRunRepo = new ReviewRunRepository(busyDb.sqlite);
    const busyService = new MergeRequestService(busyClient, busyClient, busyMrRepo, busyRunRepo);

    await busyService.listOpen(busyProject, true);
    busyClient.details = [makeMr({ headSha: HEAD_B }), makeMr({ headSha: HEAD_C })];

    await expect(busyService.getChanges(busyProject, 1, false)).rejects.toMatchObject({
      statusCode: 409,
      message: "MR #1 is receiving new commits; try again",
    });

    db.close();
    busyDb.close();
  });

  test("persists changes in SQLite across restarts, flags cached snapshot stale, and rejects stale head", async () => {
    const db = new StudioDatabase(":memory:");
    const project = seedProject(db);
    const client = new DelayedStubClient();
    const mrRepo = new MergeRequestRepository(db.sqlite);
    const runRepo = new ReviewRunRepository(db.sqlite);
    const firstService = new MergeRequestService(client, client, mrRepo, runRepo);

    await firstService.listOpen(project, true);
    await firstService.getChanges(project, 1, false);
    expect(client.fileCalls).toBe(1);

    const restarted = new MergeRequestService(client, client, mrRepo, runRepo);
    const cached = restarted.getCachedChanges(project, 1);

    expect(cached).not.toBeNull();
    expect(cached?.stale).toBe(true);
    expect(cached?.files.length).toBe(1);

    const verified = await restarted.getChanges(project, 1, false);

    expect(verified.stale).toBe(false);
    expect(client.fileCalls).toBe(1);

    client.listed = [makeMr({ headSha: HEAD_B })];
    client.stats.set(1, { headSha: HEAD_B, baseSha: BASE_A, additions: 5, deletions: 1, changedFiles: 1 });
    await restarted.listOpen(project, true);

    expect(restarted.getCachedChanges(project, 1)).toBeNull();

    client.details = [makeMr({ headSha: HEAD_B })];
    const updated = await restarted.getChanges(project, 1, false);

    expect(updated.mr.headSha).toBe(HEAD_B);
    expect(client.fileCalls).toBe(2);

    db.close();
  });

  test("caches and coalesces discussions and invalidates on comment post or refresh", async () => {
    const db = new StudioDatabase(":memory:");
    const project = seedProject(db);
    const client = new DelayedStubClient();
    const mrRepo = new MergeRequestRepository(db.sqlite);
    const runRepo = new ReviewRunRepository(db.sqlite);
    const commentRepo = new PostedCommentRepository(db.sqlite);
    const service = new MergeRequestService(client, client, mrRepo, runRepo);
    const poster = new CommentPoster(service, runRepo, commentRepo, () => {});

    expect(service.getCachedDiscussions(project.id, 1)).toMatchObject({ fetchedAt: null, stale: true, threads: [] });

    const [t1, t2] = await Promise.all([
      service.getDiscussions(project, 1, false),
      service.getDiscussions(project, 1, false),
    ]);

    expect(t1.length).toBe(1);
    expect(t2.length).toBe(1);
    expect(client.discussionCalls).toBe(1);
    expect(service.getCachedDiscussions(project.id, 1)).toMatchObject({ stale: false });

    await service.getDiscussions(project, 1, false);
    expect(client.discussionCalls).toBe(1);

    await service.getDiscussions(project, 1, true);
    expect(client.discussionCalls).toBe(2);

    await poster.postGeneralComment(project, 1, { requestId: "req-1", body: "New note" });
    expect(service.getCachedDiscussions(project.id, 1).fetchedAt).toBeNull();

    await service.getDiscussions(project, 1, false);
    expect(client.discussionCalls).toBe(3);

    db.close();
  });
});

describe("Batch repository queries and HTTP cache endpoints", () => {
  test("batch listProjects and getLatestByProject match expected counts and runs", () => {
    const db = new StudioDatabase(":memory:");
    const projectRepo = new ProjectRepository(db.sqlite);
    const mrRepo = new MergeRequestRepository(db.sqlite);
    const runRepo = new ReviewRunRepository(db.sqlite);
    const project = seedProject(db, "batch-app");

    expect(projectRepo.listProjects(false, NO_DEFAULTS)[0]?.openMrCount).toBeNull();

    projectRepo.saveProjectSettings(project.id, {
      configMode: "studio",
      configOverrideYaml: null,
      reviewMdMode: "studio",
      skillsMode: "fallback",
      mcpMode: "fallback",
    });
    mrRepo.replaceOpenForProject(
      project.id,
      [
        {
          projectId: project.id,
          number: 7,
          title: "MR 7",
          description: "",
          author: "dev",
          state: "open",
          draft: false,
          sourceBranch: "feat",
          targetBranch: "main",
          headSha: HEAD_A,
          baseSha: BASE_A,
          webUrl: "https://github.com/acme/batch-app/pull/7",
          additions: 10,
          deletions: 2,
          changedFiles: 3,
          detailsHeadSha: HEAD_A,
          platformUpdatedAt: "2026-12-29T10:00:00Z",
          fetchedAt: "2026-12-29T10:00:00Z",
        },
      ],
      "2026-12-29T10:00:00Z",
      null,
    );

    const run = runRepo.create({
      projectId: project.id,
      mrNumber: 7,
      mrTitle: "MR 7",
      headSha: HEAD_A,
      baseSha: BASE_A,
      fullReview: true,
      extraContext: null,
      kerpetenVersion: "0.17.0",
    });

    const summaries = projectRepo.listProjects(false, {
      hasConfig: true,
      hasReviewMd: true,
      hasSkills: false,
      hasMcp: false,
    });

    expect(summaries[0]?.openMrCount).toBe(1);
    expect(summaries[0]?.sourceLabels.config).toBe("studio");
    expect(summaries[0]?.sourceLabels.reviewMd).toBe("studio");
    expect(runRepo.getLatestByProject(project.id).get(7)?.id).toBe(run.id);
    expect(runRepo.getLatestAll().get(`${project.id}:7`)?.id).toBe(run.id);

    db.close();
  });

  test("serves ?cache=1 and ?refresh=1 endpoints cleanly over HTTP", async () => {
    const dir = makeTempDir("studio-http-cache-");
    const db = new StudioDatabase(join(dir, "studio.db"));
    const settingsRepo = new SettingsRepository(db.sqlite);
    const projectRepo = new ProjectRepository(db.sqlite);
    const defaultsRepo = new DefaultsRepository(db.sqlite);
    const mrRepo = new MergeRequestRepository(db.sqlite);
    const runRepo = new ReviewRunRepository(db.sqlite);
    const commentRepo = new PostedCommentRepository(db.sqlite);
    const secrets = new SecretStore(join(dir, "secrets.json"));
    const runner = new MockToolRunner();
    const kerpeten = new KerpetenCli(runner, settingsRepo);
    const doctor = new Doctor(runner, kerpeten, "0.1.0");
    const inspector = new ProjectInspector(runner);
    const scanner = new RepositoryScanner(inspector);
    const client = new DelayedStubClient();
    const mrService = new MergeRequestService(client, client, mrRepo, runRepo);
    const resolver = new EffectiveSetupResolver(inspector);
    const configValidator = new ConfigValidator(runner, kerpeten, secrets);
    const cache = new RepositoryCache(join(dir, "repos"), runner);
    const runRepos = new RunRepository(join(dir, "runs"), runner);
    const snippets = new SnippetReader(runner);
    const events = new EventHub();
    const assets = new StaticAssets();
    const lock = new InstanceLock(join(dir, "lock.json"));
    const reviewRunner = new ReviewRunner({
      runner,
      kerpeten,
      mrService,
      cache,
      runRepos,
      resolver,
      defaultsRepo,
      runRepo,
      secrets,
      snippets,
      callbacks: { onRunState: () => {}, onRunLogs: () => {} },
    });
    const commentPoster = new CommentPoster(mrService, runRepo, commentRepo, () => {});
    const server = new HttpServer({
      appVersion: "0.1.0",
      port: 0,
      assets,
      events,
      lock,
      doctor,
      settingsRepo,
      projectRepo,
      defaultsRepo,
      mrRepo,
      runRepo,
      commentRepo,
      secrets,
      scanner,
      mrService,
      resolver,
      configValidator,
      kerpeten,
      reviewRunner,
      cache,
      snippets,
      commentPoster,
      onOpenWindowRequested: () => {},
      onOpenExternalUrl: () => {},
    });

    const project = seedProject(db, "http-app");

    server.start();
    try {
      const nonce = server.sessionGuard.issueNonce();
      const sessionRes = await fetch(`${server.origin}/api/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nonce }),
      });
      const { token } = (await sessionRes.json()) as { token: string };
      const headers = { Authorization: `Bearer ${token}` };

      const cachedMrsEmpty = await fetch(`${server.origin}/api/projects/${project.id}/merge-requests?cache=1`, { headers });

      expect(cachedMrsEmpty.status).toBe(200);
      expect(await cachedMrsEmpty.json()).toMatchObject({ fetchedAt: null, stale: true, items: [] });

      const cachedChangesMiss = await fetch(
        `${server.origin}/api/projects/${project.id}/merge-requests/1/changes?cache=1`,
        { headers },
      );

      expect(cachedChangesMiss.status).toBe(204);

      const liveMrs = await fetch(`${server.origin}/api/projects/${project.id}/merge-requests`, { headers });

      expect(liveMrs.status).toBe(200);
      expect(client.listCalls).toBe(1);

      const cachedMrsFresh = await fetch(`${server.origin}/api/projects/${project.id}/merge-requests?cache=1`, { headers });

      expect(await cachedMrsFresh.json()).toMatchObject({ stale: false });

      const liveChanges = await fetch(`${server.origin}/api/projects/${project.id}/merge-requests/1/changes`, { headers });

      expect(liveChanges.status).toBe(200);
      expect(await liveChanges.json()).toMatchObject({ stale: false });

      const cachedChangesHit = await fetch(
        `${server.origin}/api/projects/${project.id}/merge-requests/1/changes?cache=1`,
        { headers },
      );

      expect(cachedChangesHit.status).toBe(200);
      expect(await cachedChangesHit.json()).toMatchObject({ stale: true, viewedFiles: [] });

      const cachedDiscMiss = await fetch(
        `${server.origin}/api/projects/${project.id}/merge-requests/1/discussions?cache=1`,
        { headers },
      );

      expect(await cachedDiscMiss.json()).toMatchObject({ fetchedAt: null, stale: true, threads: [] });

      const liveDisc = await fetch(`${server.origin}/api/projects/${project.id}/merge-requests/1/discussions`, {
        headers,
      });

      expect(liveDisc.status).toBe(200);
      expect(Array.isArray(await liveDisc.json())).toBe(true);

      const cachedDiscHit = await fetch(
        `${server.origin}/api/projects/${project.id}/merge-requests/1/discussions?cache=1`,
        { headers },
      );

      expect(await cachedDiscHit.json()).toMatchObject({ stale: false });

      const sys1 = await fetch(`${server.origin}/api/system`, { headers });

      expect(sys1.status).toBe(200);
      const runnerCount = runner.calls.length;
      const sys2 = await fetch(`${server.origin}/api/system`, { headers });

      expect(sys2.status).toBe(200);
      expect(runner.calls.length).toBe(runnerCount);

      const sysRefresh = await fetch(`${server.origin}/api/system?refresh=1`, { headers });

      expect(sysRefresh.status).toBe(200);
      expect(runner.calls.length).toBeGreaterThan(runnerCount);
    } finally {
      server.stop();
      db.close();
    }
  });
});

function makeProjectSummary(id: string, name: string): ProjectSummary {
  return {
    id,
    rootId: null,
    path: `/tmp/${name}`,
    commonDir: `/tmp/${name}/.git`,
    name,
    platform: "github",
    platformOverride: null,
    effectivePlatform: "github",
    host: "github.com",
    remotePath: `acme/${name}`,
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
      baseRef: BASE_A,
    },
    openMrCount: 1,
    hidden: false,
    missing: false,
    scannedAt: "2026-12-29T10:00:00Z",
    sourceLabels: { config: "missing", reviewMd: "missing", skills: "missing", mcp: "missing" },
  };
}

function makeMrRecord(projectId: string, number: number, headSha = HEAD_A): MergeRequestRecord {
  return {
    projectId,
    number,
    title: `${projectId} MR #${number}`,
    description: "",
    author: "dev",
    state: "open",
    draft: false,
    sourceBranch: `feat-${number}`,
    targetBranch: "main",
    headSha,
    baseSha: BASE_A,
    webUrl: `https://github.com/acme/${projectId}/pull/${number}`,
    additions: 10,
    deletions: 2,
    changedFiles: 1,
    detailsHeadSha: headSha,
    platformUpdatedAt: "2026-12-29T10:00:00Z",
    fetchedAt: "2026-12-29T10:00:00Z",
    latestRun: null,
  };
}

function makeRunSummary(id: string, projectId: string, mrNumber: number): ReviewRunSummary {
  return {
    id,
    projectId,
    mrNumber,
    mrTitle: `MR #${mrNumber}`,
    headSha: HEAD_A,
    baseSha: BASE_A,
    state: "succeeded",
    phase: "complete",
    fullReview: true,
    kerpetenVersion: "0.17.0",
    reviewerProvider: "chatgpt",
    reviewerModel: "gpt-6.3-astra",
    reviewerEffort: null,
    reviewerProfile: "normal",
    judgeProvider: "chatgpt",
    judgeModel: "gpt-6-luna",
    judgeEffort: "max",
    guideProvider: null,
    guideModel: null,
    guideEffort: null,
    findingCount: 0,
    highestScore: null,
    inputTokens: 100,
    outputTokens: 50,
    failureReason: null,
    failureMessage: null,
    createdAt: "2026-12-29T10:00:00Z",
    startedAt: "2026-12-29T10:00:00Z",
    finishedAt: "2026-12-29T10:01:00Z",
  };
}

function makeLoaderApi(overrides: Partial<StudioLoaderApi>): StudioLoaderApi {
  const emptySystem: SystemStatus = {
    appVersion: "0.1.0",
    platform: "linux-x64",
    tools: [],
    accounts: { github: [], gitlab: [], chatgpt: { loggedIn: true, detail: "ok" } },
    problems: [],
  };
  const emptySettings: StudioSettings = {
    theme: "dark",
    kerpetenBin: null,
    windowRenderer: null,
    skipDirectories: [],
  };
  const emptyDefaults: DefaultsBundle = {
    config: { yaml: "", enabled: false, updatedAt: null },
    reviewMd: { content: "", enabled: false, updatedAt: null },
    skills: [],
    mcpServers: [],
  };

  return {
    getSystem: async () => emptySystem,
    getSettings: async () => emptySettings,
    listRoots: async (): Promise<RootRecord[]> => [],
    listProjects: async (): Promise<ProjectSummary[]> => [makeProjectSummary("p1", "alpha"), makeProjectSummary("p2", "beta")],
    getCachedMergeRequests: async (projectId): Promise<MergeRequestList> => ({
      items: [],
      fetchedAt: null,
      stale: true,
      problem: null,
      sizeProblem: null,
    }),
    listMergeRequests: async (projectId): Promise<MergeRequestList> => ({
      items: [makeMrRecord(projectId, 1)],
      fetchedAt: "2026-12-29T10:00:00Z",
      stale: false,
      problem: null,
      sizeProblem: null,
    }),
    getCachedMergeRequestChanges: async () => undefined,
    getMergeRequestChanges: async (projectId, mrNumber): Promise<MergeRequestChanges> => ({
      mr: makeMrRecord(projectId, mrNumber),
      files: [{ path: "src/a.ts", oldPath: null, status: "modified", additions: 2, deletions: 1, patch: "@@ -1 +1 @@\n-a\n+b", omitted: null }],
      fetchedAt: "2026-12-29T10:00:00Z",
      stale: false,
    }),
    getCachedDiscussions: async (): Promise<CachedDiscussions> => ({ threads: [], fetchedAt: null, stale: true }),
    getDiscussions: async (): Promise<DiscussionThread[]> => [],
    listRuns: async (projectId): Promise<ReviewRunSummary[]> => (projectId ? [makeRunSummary(`run-${projectId}`, projectId, 1)] : []),
    getRun: async (runId): Promise<ReviewRunDetail> => ({
      ...makeRunSummary(runId, "p1", 1),
      extraContext: null,
      attribution: null,
      effectiveConfig: null,
      effectiveReviewMd: null,
      configHash: null,
      exitCode: 0,
      reviewJson: null,
      findings: [],
      postedComments: [],
      summaryBody: null,
      summaryBodyWithoutMarker: null,
      usage: [],
    }),
    getRunLogs: async (): Promise<LogLine[]> => [],
    getDefaults: async () => emptyDefaults,
    listSecrets: async (): Promise<SecretInfo[]> => [],
    ...overrides,
  };
}

describe("StudioLoader startup, staleness honesty, prioritization, and race safety", () => {
  test("does not block startup projects and Active MRs on slow /api/system", async () => {
    let systemDone = false;
    const api = makeLoaderApi({
      getSystem: async () => {
        await sleep(220);
        systemDone = true;

        return {
          appVersion: "0.1.0",
          platform: "linux-x64",
          tools: [],
          accounts: { github: [], gitlab: [], chatgpt: { loggedIn: true, detail: "ok" } },
          problems: [],
        };
      },
      listMergeRequests: async (projectId) => {
        await sleep(10);

        return {
          items: [makeMrRecord(projectId, 1)],
          fetchedAt: "2026-12-29T10:00:00Z",
          stale: false,
          problem: null,
          sizeProblem: null,
        };
      },
    });
    const store = new Store();
    const loader = new StudioLoader(api, store);
    const start = performance.now();

    await loader.bootstrapData();
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(150);
    expect(systemDone).toBe(false);
    expect(store.get().projects.length).toBe(2);
    expect(store.get().mergeRequests.length).toBe(1);
    expect(store.get().runs.length).toBe(1);

    await sleep(250);
    expect(systemDone).toBe(true);
    expect(store.get().system).not.toBeNull();
  });

  test("prevents project switch race conditions for both MRs and runs", async () => {
    const api = makeLoaderApi({
      listMergeRequests: async (projectId) => {
        await sleep(projectId === "p1" ? 100 : 15);

        return {
          items: [makeMrRecord(projectId, projectId === "p1" ? 11 : 22)],
          fetchedAt: "2026-12-29T10:00:00Z",
          stale: false,
          problem: null,
          sizeProblem: null,
        };
      },
      listRuns: async (projectId) => {
        await sleep(projectId === "p1" ? 100 : 15);

        return projectId ? [makeRunSummary(`run-${projectId}`, projectId, 1)] : [];
      },
    });
    const store = new Store();
    const loader = new StudioLoader(api, store);

    const first = loader.selectProject("p1", true);

    await sleep(10);
    const second = loader.selectProject("p2", true);

    await Promise.all([first, second]);

    expect(store.get().activeProjectId).toBe("p2");
    expect(store.get().mergeRequests.map((mr) => mr.number)).toEqual([22]);
    expect(store.get().runs.map((run) => run.id)).toEqual(["run-p2"]);
  });

  test("shows cached stale MR list and cached MR changes honestly while verifying live data", async () => {
    const observedListStates: { stale: boolean; loading: boolean; count: number }[] = [];
    const observedChangeStates: { stale: boolean; loading: boolean; head: string | null }[] = [];
    const api = makeLoaderApi({
      getCachedMergeRequests: async (projectId) => ({
        items: [makeMrRecord(projectId, 1, HEAD_A)],
        fetchedAt: "2026-01-01T00:00:00Z",
        stale: true,
        problem: null,
        sizeProblem: null,
      }),
      listMergeRequests: async (projectId) => {
        await sleep(30);

        return {
          items: [makeMrRecord(projectId, 1, HEAD_B), makeMrRecord(projectId, 2, HEAD_B)],
          fetchedAt: "2026-12-29T10:05:00Z",
          stale: false,
          problem: null,
          sizeProblem: null,
        };
      },
      getCachedMergeRequestChanges: async (projectId, mrNumber) => ({
        mr: makeMrRecord(projectId, mrNumber, HEAD_A),
        files: [{ path: "old.ts", oldPath: null, status: "modified", additions: 1, deletions: 0, patch: "@@ -1 +1 @@\n+a", omitted: null }],
        fetchedAt: "2026-01-01T00:00:00Z",
        stale: true,
      }),
      getMergeRequestChanges: async (projectId, mrNumber) => {
        await sleep(30);

        return {
          mr: makeMrRecord(projectId, mrNumber, HEAD_B),
          files: [{ path: "new.ts", oldPath: null, status: "modified", additions: 2, deletions: 1, patch: "@@ -1 +1 @@\n+b", omitted: null }],
          fetchedAt: "2026-12-29T10:05:00Z",
          stale: false,
        };
      },
    });
    const store = new Store();

    store.subscribe((state) => {
      observedListStates.push({ stale: state.mrStale, loading: state.mrLoading, count: state.mergeRequests.length });
      observedChangeStates.push({
        stale: state.mrChangesStale,
        loading: state.mrChangesLoading,
        head: state.mrChanges?.mr.headSha ?? null,
      });
    });

    const loader = new StudioLoader(api, store);

    await loader.selectProject("p1", true);
    expect(observedListStates.some((s) => s.count === 1 && s.stale && s.loading)).toBe(true);
    expect(store.get().mrStale).toBe(false);
    expect(store.get().mrLoading).toBe(false);
    expect(store.get().mergeRequests.length).toBe(2);

    await loader.openMergeRequest("p1", 1, "changes");
    expect(observedChangeStates.some((s) => s.head === HEAD_A && s.stale && s.loading)).toBe(true);
    expect(store.get().mrChangesStale).toBe(false);
    expect(store.get().mrChanges?.mr.headSha).toBe(HEAD_B);
  });

  test("prioritizes active Changes tab over Discussions and guards rapid MR switching", async () => {
    const events: string[] = [];
    const api = makeLoaderApi({
      getMergeRequestChanges: async (projectId, mrNumber) => {
        events.push(`changes:start:${mrNumber}`);
        await sleep(mrNumber === 1 ? 80 : 15);
        events.push(`changes:end:${mrNumber}`);

        return {
          mr: makeMrRecord(projectId, mrNumber, mrNumber === 1 ? HEAD_A : HEAD_B),
          files: [{ path: `mr-${mrNumber}.ts`, oldPath: null, status: "modified", additions: 1, deletions: 0, patch: "@@ -1 +1 @@\n+x", omitted: null }],
          fetchedAt: "2026-12-29T10:00:00Z",
          stale: false,
        };
      },
      getDiscussions: async (_projectId, mrNumber) => {
        events.push(`discussions:start:${mrNumber}`);
        await sleep(10);

        return [];
      },
    });
    const store = new Store();
    const loader = new StudioLoader(api, store);

    store.update({ activeProjectId: "p1" });

    const openFirst = loader.openMergeRequest("p1", 1, "changes");

    await sleep(15);
    expect(events).toEqual(["changes:start:1"]);

    const openSecond = loader.openMergeRequest("p1", 2, "changes");

    await Promise.all([openFirst, openSecond]);
    await sleep(30);

    expect(store.get().activeMr).toEqual({ projectId: "p1", number: 2 });
    expect(store.get().mrChanges?.mr.number).toBe(2);
    expect(store.get().mrChanges?.mr.headSha).toBe(HEAD_B);
    expect(events.indexOf("changes:end:2")).toBeLessThan(events.indexOf("discussions:start:2"));
  });
});
