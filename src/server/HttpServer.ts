import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import type { Doctor } from "../app/Doctor.ts";
import type { InstanceLock } from "../app/InstanceLock.ts";
import { CommentMarker } from "../comments/CommentMarker.ts";
import { CommentPoster, CommentPostError } from "../comments/CommentPoster.ts";
import { CommentRenderer } from "../comments/CommentRenderer.ts";
import type { ConfigValidator } from "../defaults/ConfigValidator.ts";
import type { EffectiveSetupResolver } from "../defaults/EffectiveSetupResolver.ts";
import { McpComposer } from "../defaults/McpComposer.ts";
import { SkillComposer } from "../defaults/SkillComposer.ts";
import { PlatformCallError } from "../platform/PlatformClient.ts";
import type { MergeRequestService } from "../platform/MergeRequestService.ts";
import type { RepositoryScanner } from "../projects/RepositoryScanner.ts";
import type { KerpetenCli } from "../review/KerpetenCli.ts";
import type { RepositoryCache } from "../review/RepositoryCache.ts";
import type { ReviewRunner } from "../review/ReviewRunner.ts";
import type { SnippetReader } from "../review/SnippetReader.ts";
import type {
  ConfigMode,
  FindingCommentRequest,
  GeneralCommentRequest,
  KnownPlatform,
  LineCommentRequest,
  McpMode,
  ReviewMdMode,
  RunState,
  SkillsMode,
  StartRunRequest,
  StudioSettings,
} from "../shared/types/api.ts";
import type { DefaultsRepository } from "../storage/DefaultsRepository.ts";
import type { MergeRequestRepository } from "../storage/MergeRequestRepository.ts";
import type { PostedCommentRepository } from "../storage/PostedCommentRepository.ts";
import type { ProjectRepository } from "../storage/ProjectRepository.ts";
import type { ReviewRunRepository } from "../storage/ReviewRunRepository.ts";
import { SecretStore } from "../storage/SecretStore.ts";
import type { SettingsRepository } from "../storage/SettingsRepository.ts";
import type { EventHub } from "./EventHub.ts";
import { SessionGuard } from "./SessionGuard.ts";
import type { StaticAssets } from "./StaticAssets.ts";

export interface HttpServerDeps {
  readonly appVersion: string;
  readonly port: number;
  readonly assets: StaticAssets;
  readonly events: EventHub;
  readonly lock: InstanceLock;
  readonly doctor: Doctor;
  readonly settingsRepo: SettingsRepository;
  readonly projectRepo: ProjectRepository;
  readonly defaultsRepo: DefaultsRepository;
  readonly mrRepo: MergeRequestRepository;
  readonly runRepo: ReviewRunRepository;
  readonly commentRepo: PostedCommentRepository;
  readonly secrets: SecretStore;
  readonly scanner: RepositoryScanner;
  readonly mrService: MergeRequestService;
  readonly resolver: EffectiveSetupResolver;
  readonly configValidator: ConfigValidator;
  readonly kerpeten: KerpetenCli;
  readonly reviewRunner: ReviewRunner;
  readonly cache: RepositoryCache;
  readonly snippets: SnippetReader;
  readonly commentPoster: CommentPoster;
  readonly onOpenWindowRequested: () => void;
  readonly onOpenExternalUrl: (url: string) => void;
}

export class HttpServer {
  private readonly deps: HttpServerDeps;

  private server: ReturnType<typeof Bun.serve> | null = null;

  private guard: SessionGuard | null = null;

  public constructor(deps: HttpServerDeps) {
    this.deps = deps;
  }

  public get port(): number {
    if (this.server === null) throw new Error("Server is not started");

    return this.server.port ?? this.deps.port;
  }

  public get origin(): string {
    return this.sessionGuard.origin;
  }

  public get sessionGuard(): SessionGuard {
    if (this.guard === null) throw new Error("Server is not started");

    return this.guard;
  }

  public start(): number {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: this.deps.port,
      idleTimeout: 120,
      fetch: (request, srv) => this.handle(request, srv),
    });

    this.server = server;
    const boundPort = server.port ?? this.deps.port;

    this.guard = new SessionGuard(boundPort);

    return boundPort;
  }

  public stop(): void {
    this.server?.stop(true);
    this.server = null;
  }

  private async handle(request: Request, server: ReturnType<typeof Bun.serve>): Promise<Response> {
    const guard = this.sessionGuard;
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    const hostCheck = guard.validateHostAndOrigin(request);

    if (!hostCheck.ok) {
      return this.error(403, "forbidden", hostCheck.reason);
    }

    if (method === "GET" && pathname === "/api/health") {
      return this.json(200, { app: "kerpeten-studio", version: this.deps.appVersion });
    }

    if (method === "POST" && pathname === "/api/window") {
      const secret = request.headers.get("x-studio-lock-secret");

      if (!this.deps.lock.verifySecret(secret)) {
        return this.error(401, "unauthorized", "Invalid lock secret");
      }

      this.deps.onOpenWindowRequested();

      return this.json(202, { ok: true });
    }

    if (method === "POST" && pathname === "/api/session") {
      const body = await this.readJsonBody<{ nonce?: unknown }>(request);

      if (!body.ok) return body.response;

      const nonce = typeof body.data.nonce === "string" ? body.data.nonce : "";
      const token = guard.exchangeNonce(nonce);

      if (token === null) {
        return this.error(401, "invalid_nonce", "Session nonce is invalid or expired");
      }

      return this.json(200, { token });
    }

    if (!pathname.startsWith("/api/")) {
      if (method !== "GET" && method !== "HEAD") {
        return this.error(405, "method_not_allowed", "Method not allowed");
      }

      const asset = this.deps.assets.get(pathname);

      if (asset === null) {
        const index = this.deps.assets.get("/index.html");

        if (index === null) return this.error(404, "not_found", "Asset not found");

        return new Response(index.bytes, { status: 200, headers: guard.securityHeaders(index.contentType) });
      }

      return new Response(asset.bytes, { status: 200, headers: guard.securityHeaders(asset.contentType) });
    }

    if (!guard.isAuthorized(request)) {
      return this.error(401, "unauthorized", "Valid session token is required");
    }

    if (method === "GET" && pathname === "/api/events") {
      server.timeout(request, 0);
      const after = Number.parseInt(url.searchParams.get("after") ?? "0", 10);

      return this.deps.events.createStreamResponse(Number.isFinite(after) ? after : 0, guard.securityHeaders());
    }

    try {
      return await this.routeApi(method, pathname, url, request);
    } catch (error) {
      if (error instanceof CommentPostError) {
        return this.error(error.statusCode, error.code, error.message, error.details);
      }

      if (error instanceof PlatformCallError) {
        return this.error(error.statusCode, "platform_error", error.message);
      }

      return this.error(500, "internal_error", error instanceof Error ? error.message : String(error));
    }
  }

  private async routeApi(method: string, pathname: string, url: URL, request: Request): Promise<Response> {
    const {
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
      events,
    } = this.deps;

    if (method === "GET" && pathname === "/api/system") {
      return this.json(200, await doctor.inspect(url.searchParams.get("refresh") === "1"));
    }

    if (method === "GET" && pathname === "/api/settings") {
      return this.json(200, settingsRepo.getAll());
    }

    if (method === "PATCH" && pathname === "/api/settings") {
      const body = await this.readJsonBody<Partial<StudioSettings>>(request);

      if (!body.ok) return body.response;

      return this.json(200, settingsRepo.patch(body.data));
    }

    if (method === "GET" && pathname === "/api/fs/directories") {
      const rawPath = url.searchParams.get("path")?.trim() || homedir();
      const target = resolve(rawPath);

      if (!existsSync(target) || !statSync(target).isDirectory()) {
        return this.error(404, "not_found", `Directory does not exist: ${target}`);
      }

      const real = realpathSync(target);
      const entries = readdirSync(real, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b));

      const parent = dirname(real);

      return this.json(200, {
        path: real,
        parent: parent === real ? null : parent,
        directories: entries,
      });
    }

    if (method === "POST" && pathname === "/api/open-external") {
      const body = await this.readJsonBody<{ projectId?: unknown; url?: unknown }>(request);

      if (!body.ok) return body.response;

      const projectId = typeof body.data.projectId === "string" ? body.data.projectId : "";
      const targetUrl = typeof body.data.url === "string" ? body.data.url : "";
      const project = projectRepo.getProject(projectId, defaultsRepo.getPresence());

      if (project === null || project.host === null) {
        return this.error(404, "not_found", "Project not found");
      }

      let parsed: URL;

      try {
        parsed = new URL(targetUrl);
      } catch {
        return this.error(400, "invalid_url", "URL is invalid");
      }

      if (parsed.protocol !== "https:" || parsed.host.toLowerCase() !== project.host.toLowerCase()) {
        return this.error(403, "forbidden_url", "External links must use https on the project's configured host");
      }

      this.deps.onOpenExternalUrl(parsed.toString());

      return new Response(null, { status: 204, headers: this.sessionGuard.securityHeaders() });
    }

    if (method === "GET" && pathname === "/api/roots") {
      return this.json(200, projectRepo.listRoots());
    }

    if (method === "POST" && pathname === "/api/roots") {
      const body = await this.readJsonBody<{ path?: unknown; maxDepth?: unknown; nested?: unknown }>(request);

      if (!body.ok) return body.response;

      const rawPath = typeof body.data.path === "string" ? body.data.path.trim() : "";

      if (rawPath === "") return this.error(400, "invalid_path", "Directory path is required");

      const resolvedPath = resolve(rawPath);

      if (!existsSync(resolvedPath) || !statSync(resolvedPath).isDirectory()) {
        return this.error(400, "invalid_path", `Directory does not exist: ${resolvedPath}`);
      }

      const realPath = realpathSync(resolvedPath);
      const maxDepth =
        typeof body.data.maxDepth === "number" && Number.isInteger(body.data.maxDepth)
          ? Math.min(Math.max(body.data.maxDepth, 0), 10)
          : 5;
      const nested = body.data.nested === true;

      const existing = projectRepo.getRootByPath(realPath);
      const root = existing ?? projectRepo.createRoot({ path: realPath, maxDepth, nested });

      await this.scanRoot(root.id);

      return this.json(existing ? 200 : 201, projectRepo.getRoot(root.id));
    }

    const rootMatch = /^\/api\/roots\/([^/]+)$/.exec(pathname);

    if (rootMatch !== null) {
      const rootId = decodeURIComponent(rootMatch[1]!);

      if (method === "PATCH") {
        const body = await this.readJsonBody<{ maxDepth?: unknown; nested?: unknown }>(request);

        if (!body.ok) return body.response;

        const updated = projectRepo.updateRoot(rootId, {
          ...(typeof body.data.maxDepth === "number" ? { maxDepth: Math.min(Math.max(body.data.maxDepth, 0), 10) } : {}),
          ...(typeof body.data.nested === "boolean" ? { nested: body.data.nested } : {}),
        });

        return updated === null ? this.error(404, "not_found", "Root not found") : this.json(200, updated);
      }

      if (method === "DELETE") {
        const removed = projectRepo.deleteRoot(rootId);

        return removed
          ? new Response(null, { status: 204, headers: this.sessionGuard.securityHeaders() })
          : this.error(404, "not_found", "Root not found");
      }
    }

    const rootScanMatch = /^\/api\/roots\/([^/]+)\/scan$/.exec(pathname);

    if (rootScanMatch !== null && method === "POST") {
      const rootId = decodeURIComponent(rootScanMatch[1]!);
      const root = projectRepo.getRoot(rootId);

      if (root === null) return this.error(404, "not_found", "Root not found");

      const scanId = Bun.randomUUIDv7();

      await this.scanRoot(rootId);

      return this.json(202, { scanId, root: projectRepo.getRoot(rootId) });
    }

    if (method === "GET" && pathname === "/api/projects") {
      const includeHidden = url.searchParams.get("hidden") === "1";

      return this.json(200, projectRepo.listProjects(includeHidden, defaultsRepo.getPresence()));
    }

    if (method === "GET" && pathname === "/api/merge-requests") {
      const latestAll = runRepo.getLatestAll();

      return this.json(
        200,
        mrRepo.listAllOpen((pid, num) => latestAll.get(`${pid}:${num}`) ?? null),
      );
    }

    const projectMatch = /^\/api\/projects\/([^/]+)$/.exec(pathname);

    if (projectMatch !== null) {
      const projectId = decodeURIComponent(projectMatch[1]!);

      if (method === "GET") {
        const detail = projectRepo.getProject(projectId, defaultsRepo.getPresence());

        return detail === null ? this.error(404, "not_found", "Project not found") : this.json(200, detail);
      }

      if (method === "PATCH") {
        const body = await this.readJsonBody<{ hidden?: unknown; platformOverride?: unknown }>(request);

        if (!body.ok) return body.response;

        const platformOverride =
          body.data.platformOverride === "github" || body.data.platformOverride === "gitlab"
            ? (body.data.platformOverride as KnownPlatform)
            : body.data.platformOverride === null
              ? null
              : undefined;

        const updated = projectRepo.patchProject(
          projectId,
          {
            ...(typeof body.data.hidden === "boolean" ? { hidden: body.data.hidden } : {}),
            ...(platformOverride !== undefined ? { platformOverride } : {}),
          },
          defaultsRepo.getPresence(),
        );

        return updated === null ? this.error(404, "not_found", "Project not found") : this.json(200, updated);
      }

      if (method === "DELETE") {
        const deleted = projectRepo.deleteProject(projectId);

        return deleted
          ? new Response(null, { status: 204, headers: this.sessionGuard.securityHeaders() })
          : this.error(404, "not_found", "Project not found");
      }
    }

    const projectSettingsMatch = /^\/api\/projects\/([^/]+)\/settings$/.exec(pathname);

    if (projectSettingsMatch !== null) {
      const projectId = decodeURIComponent(projectSettingsMatch[1]!);
      const project = projectRepo.getProject(projectId, defaultsRepo.getPresence());

      if (project === null) return this.error(404, "not_found", "Project not found");

      if (method === "GET") return this.json(200, project.settings);

      if (method === "PUT") {
        const body = await this.readJsonBody<Record<string, unknown>>(request);

        if (!body.ok) return body.response;

        const configMode = (["fill", "project", "studio"].includes(String(body.data.configMode))
          ? body.data.configMode
          : project.settings.configMode) as ConfigMode;

        const reviewMdMode = (["fallback", "project", "studio", "append"].includes(String(body.data.reviewMdMode))
          ? body.data.reviewMdMode
          : project.settings.reviewMdMode) as ReviewMdMode;

        const skillsMode = (["fallback", "project", "merge"].includes(String(body.data.skillsMode))
          ? body.data.skillsMode
          : project.settings.skillsMode) as SkillsMode;

        const mcpMode = (["fallback", "project", "merge"].includes(String(body.data.mcpMode))
          ? body.data.mcpMode
          : project.settings.mcpMode) as McpMode;

        const configOverrideYaml =
          typeof body.data.configOverrideYaml === "string"
            ? body.data.configOverrideYaml.trim() || null
            : body.data.configOverrideYaml === null
              ? null
              : project.settings.configOverrideYaml;

        const saved = projectRepo.saveProjectSettings(projectId, {
          configMode,
          configOverrideYaml,
          reviewMdMode,
          skillsMode,
          mcpMode,
        });

        return this.json(200, saved);
      }
    }

    const effectiveMatch = /^\/api\/projects\/([^/]+)\/effective$/.exec(pathname);

    if (effectiveMatch !== null && method === "GET") {
      const projectId = decodeURIComponent(effectiveMatch[1]!);
      const project = projectRepo.getProject(projectId, defaultsRepo.getPresence());

      if (project === null) return this.error(404, "not_found", "Project not found");

      const cli = await kerpeten.resolve();
      const plan = await resolver.resolveForCommit({
        project,
        repoPath: project.path,
        baseRev: project.inspection.baseRef,
        defaults: defaultsRepo.getBundle(),
        kerpetenVersion: cli.version ?? "0.17.0",
      });

      return this.json(200, plan.effectiveSetup);
    }

    const trustMatch = /^\/api\/projects\/([^/]+)\/trust$/.exec(pathname);

    if (trustMatch !== null) {
      const projectId = decodeURIComponent(trustMatch[1]!);
      const project = projectRepo.getProject(projectId, defaultsRepo.getPresence());

      if (project === null) return this.error(404, "not_found", "Project not found");

      const body = await this.readJsonBody<{ variable?: unknown; url?: unknown }>(request);

      if (!body.ok) return body.response;

      const variable = typeof body.data.variable === "string" ? body.data.variable.trim() : "";
      const endpointUrl = typeof body.data.url === "string" ? body.data.url.trim() : "";

      if (variable === "" || endpointUrl === "") {
        return this.error(400, "invalid_trust", "variable and url are required");
      }

      if (method === "POST") {
        projectRepo.addTrustedEndpoint(projectId, variable, endpointUrl);

        return new Response(null, { status: 204, headers: this.sessionGuard.securityHeaders() });
      }

      if (method === "DELETE") {
        projectRepo.removeTrustedEndpoint(projectId, variable, endpointUrl);

        return new Response(null, { status: 204, headers: this.sessionGuard.securityHeaders() });
      }
    }

    const mrsMatch = /^\/api\/projects\/([^/]+)\/merge-requests$/.exec(pathname);

    if (mrsMatch !== null && method === "GET") {
      const projectId = decodeURIComponent(mrsMatch[1]!);
      const project = projectRepo.getProject(projectId, defaultsRepo.getPresence());

      if (project === null) return this.error(404, "not_found", "Project not found");

      if (url.searchParams.get("cache") === "1") {
        return this.json(200, mrService.getCachedOpen(project));
      }

      const refresh = url.searchParams.get("refresh") === "1";
      const result = await mrService.listOpen(project, refresh);

      if (!result.stale) events.emit({ type: "mrs.updated", projectId });

      return this.json(200, result);
    }

    const mrDetailMatch = /^\/api\/projects\/([^/]+)\/merge-requests\/([1-9][0-9]*)$/.exec(pathname);

    if (mrDetailMatch !== null && method === "GET") {
      const projectId = decodeURIComponent(mrDetailMatch[1]!);
      const mrNumber = Number.parseInt(mrDetailMatch[2]!, 10);
      const project = projectRepo.getProject(projectId, defaultsRepo.getPresence());

      if (project === null) return this.error(404, "not_found", "Project not found");

      let mr = mrRepo.getOne(projectId, mrNumber, (pid, num) => runRepo.getLatestForMr(pid, num));

      if (mr === null) {
        await mrService.fetchFreshDetail(project, mrNumber);
        mr = mrRepo.getOne(projectId, mrNumber, (pid, num) => runRepo.getLatestForMr(pid, num));
      }

      if (mr === null) return this.error(404, "not_found", `MR #${mrNumber} not found`);

      const runs = runRepo.listRuns({ projectId, mrNumber, limit: 50 });
      const postedComments = commentRepo.listForMr(projectId, mrNumber);

      return this.json(200, { mr, runs, postedComments });
    }

    const commitsMatch = /^\/api\/projects\/([^/]+)\/merge-requests\/([1-9][0-9]*)\/commits$/.exec(pathname);

    if (commitsMatch && method === "GET") {
      const projectId = decodeURIComponent(commitsMatch[1]!);
      const mrNumber = Number(commitsMatch[2]);
      const project = projectRepo.getProject(projectId, defaultsRepo.getPresence());

      if (!project) return this.error(404, "not_found", "Project not found");

      const target = mrService.targetFor(project);
      const commits = await mrService.clientFor(target.platform).getCommits(target, mrNumber);
      const run = runRepo.listRuns({ projectId, mrNumber, state: "succeeded", limit: 1 })[0];
      const review = run ? { sha: run.headSha, date: run.finishedAt ?? run.createdAt } : null;

      return this.json(200, { commits, review });
    }

    const mrDiscMatch = /^\/api\/projects\/([^/]+)\/merge-requests\/([1-9][0-9]*)\/discussions$/.exec(pathname);

    if (mrDiscMatch !== null && method === "GET") {
      const projectId = decodeURIComponent(mrDiscMatch[1]!);
      const mrNumber = Number.parseInt(mrDiscMatch[2]!, 10);
      const project = projectRepo.getProject(projectId, defaultsRepo.getPresence());

      if (project === null) return this.error(404, "not_found", "Project not found");

      if (url.searchParams.get("cache") === "1") {
        return this.json(200, mrService.getCachedDiscussions(projectId, mrNumber));
      }

      const threads = await mrService.getDiscussions(project, mrNumber, url.searchParams.get("refresh") === "1");

      return this.json(200, threads);
    }

    const mrCommentsMatch = /^\/api\/projects\/([^/]+)\/merge-requests\/([1-9][0-9]*)\/comments$/.exec(pathname);

    if (mrCommentsMatch !== null && method === "POST") {
      const projectId = decodeURIComponent(mrCommentsMatch[1]!);
      const mrNumber = Number.parseInt(mrCommentsMatch[2]!, 10);
      const project = projectRepo.getProject(projectId, defaultsRepo.getPresence());

      if (project === null) return this.error(404, "not_found", "Project not found");

      const body = await this.readJsonBody<GeneralCommentRequest>(request);

      if (!body.ok) return body.response;

      const posted = await commentPoster.postGeneralComment(project, mrNumber, body.data);

      return this.json(201, posted);
    }

    const mrChangesMatch = /^\/api\/projects\/([^/]+)\/merge-requests\/([1-9][0-9]*)\/changes$/.exec(pathname);

    if (mrChangesMatch !== null && method === "GET") {
      const projectId = decodeURIComponent(mrChangesMatch[1]!);
      const mrNumber = Number.parseInt(mrChangesMatch[2]!, 10);
      const project = projectRepo.getProject(projectId, defaultsRepo.getPresence());

      if (project === null) return this.error(404, "not_found", "Project not found");

      if (url.searchParams.get("cache") === "1") {
        const cached = mrService.getCachedChanges(project, mrNumber);

        if (cached === null) {
          return new Response(null, { status: 204, headers: this.sessionGuard.securityHeaders() });
        }

        return this.json(200, {
          ...cached,
          viewedFiles: mrRepo.viewedFiles(projectId, mrNumber, cached.mr.headSha),
        });
      }

      const changes = await mrService.getChanges(project, mrNumber, url.searchParams.get("refresh") === "1");

      return this.json(200, { ...changes, viewedFiles: mrRepo.viewedFiles(projectId, mrNumber, changes.mr.headSha) });
    }

    if (mrChangesMatch !== null && method === "PUT") {
      const projectId = decodeURIComponent(mrChangesMatch[1]!);
      const number = Number(mrChangesMatch[2]);
      const body = await this.readJsonBody<{ path: string; viewed: boolean; headSha: string }>(request);

      if (!body.ok) return body.response;

      const data = body.data;

      if (!data || typeof data.path !== "string" || !data.path || typeof data.viewed !== "boolean") {
        return this.error(400, "invalid_input", "Expected a file path and viewed state");
      }

      const mr = mrRepo.getOne(projectId, number, () => null);

      if (!mr || data.headSha !== mr.headSha) return this.error(409, "stale_head", "Refresh the MR before marking files");

      mrRepo.markViewed(projectId, number, mr.headSha, data.path, data.viewed);

      return this.json(200, { viewed: data.viewed });
    }

    const mrLineCommentsMatch = /^\/api\/projects\/([^/]+)\/merge-requests\/([1-9][0-9]*)\/line-comments$/.exec(pathname);

    if (mrLineCommentsMatch !== null && method === "POST") {
      const projectId = decodeURIComponent(mrLineCommentsMatch[1]!);
      const mrNumber = Number.parseInt(mrLineCommentsMatch[2]!, 10);
      const project = projectRepo.getProject(projectId, defaultsRepo.getPresence());

      if (project === null) return this.error(404, "not_found", "Project not found");

      const body = await this.readJsonBody<LineCommentRequest>(request);

      if (!body.ok) return body.response;

      const posted = await commentPoster.postLineComment(project, mrNumber, body.data);

      return this.json(201, posted);
    }

    const mrRunsMatch = /^\/api\/projects\/([^/]+)\/merge-requests\/([1-9][0-9]*)\/runs$/.exec(pathname);

    if (mrRunsMatch !== null && method === "POST") {
      const projectId = decodeURIComponent(mrRunsMatch[1]!);
      const mrNumber = Number.parseInt(mrRunsMatch[2]!, 10);
      const project = projectRepo.getProject(projectId, defaultsRepo.getPresence());

      if (project === null) return this.error(404, "not_found", "Project not found");

      const body = await this.readJsonBody<StartRunRequest>(request);

      if (!body.ok) return body.response;

      if (runRepo.hasActiveRun(projectId, mrNumber)) {
        return this.error(409, "run_active", `A review run is already active for MR #${mrNumber}`);
      }

      const mr = mrRepo.getOne(projectId, mrNumber, () => null);
      const fresh = mr ?? (await mrService.fetchFreshDetail(project, mrNumber));
      const run = await reviewRunner.enqueue(
        project,
        mrNumber,
        fresh.title,
        fresh.headSha,
        fresh.baseSha ?? "",
        body.data,
      );

      return this.json(202, run);
    }

    if (method === "GET" && pathname === "/api/runs") {
      const projectId = url.searchParams.get("project") ?? undefined;
      const mrRaw = url.searchParams.get("mr");
      const mrNumber = mrRaw ? Number.parseInt(mrRaw, 10) : undefined;
      const state = (url.searchParams.get("state") as RunState | null) ?? undefined;

      return this.json(
        200,
        runRepo.listRuns({
          projectId,
          mrNumber: mrNumber !== undefined && Number.isFinite(mrNumber) ? mrNumber : undefined,
          state,
        }),
      );
    }

    const runMatch = /^\/api\/runs\/([^/]+)$/.exec(pathname);

    if (runMatch !== null) {
      const runId = decodeURIComponent(runMatch[1]!);

      if (method === "GET") {
        const detail = runRepo.getDetail(
          runId,
          (pid, num) => commentRepo.listForMr(pid, num),
          (body) => CommentRenderer.stripSummaryMarker(body),
        );

        return detail === null ? this.error(404, "not_found", "Run not found") : this.json(200, detail);
      }

      if (method === "DELETE") {
        const deleted = runRepo.deleteFinished(runId);

        return deleted
          ? new Response(null, { status: 204, headers: this.sessionGuard.securityHeaders() })
          : this.error(409, "run_active_or_missing", "Run is still active or does not exist");
      }
    }

    const runLogsMatch = /^\/api\/runs\/([^/]+)\/logs$/.exec(pathname);

    if (runLogsMatch !== null && method === "GET") {
      const runId = decodeURIComponent(runLogsMatch[1]!);
      const after = Number.parseInt(url.searchParams.get("after") ?? "0", 10);

      return this.json(200, runRepo.getLogs(runId, Number.isFinite(after) ? after : 0));
    }

    const runRawMatch = /^\/api\/runs\/([^/]+)\/raw$/.exec(pathname);

    if (runRawMatch !== null && method === "GET") {
      const runId = decodeURIComponent(runRawMatch[1]!);
      const raw = runRepo.getRawJson(runId);

      return raw === null ? this.error(404, "not_found", "Raw JSON not available") : this.json(200, raw);
    }

    const runCancelMatch = /^\/api\/runs\/([^/]+)\/cancel$/.exec(pathname);

    if (runCancelMatch !== null && method === "POST") {
      const runId = decodeURIComponent(runCancelMatch[1]!);
      const cancelled = reviewRunner.cancel(runId);

      return cancelled
        ? this.json(202, { ok: true })
        : this.error(404, "not_found", "No active run found with that id");
    }

    const runSnippetMatch = /^\/api\/runs\/([^/]+)\/snippet$/.exec(pathname);

    if (runSnippetMatch !== null && method === "GET") {
      const runId = decodeURIComponent(runSnippetMatch[1]!);
      const run = runRepo.getSummary(runId);

      if (run === null) return this.error(404, "not_found", "Run not found");

      const file = url.searchParams.get("file") ?? "";
      const start = Number.parseInt(url.searchParams.get("start") ?? "1", 10);
      const end = Number.parseInt(url.searchParams.get("end") ?? String(start), 10);

      if (file === "" || file.includes("..") || file.startsWith("/")) {
        return this.error(400, "invalid_path", "Invalid repository file path");
      }

      const project = projectRepo.getProject(run.projectId, defaultsRepo.getPresence());

      if (project === null) return this.error(404, "not_found", "Project not found");

      const cacheDir = cache.cachePath(project.id);
      const repoDir = existsSync(cacheDir) ? cacheDir : project.path;
      const snippet = await snippets.read({
        repoDir,
        baseSha: run.baseSha,
        headSha: run.headSha,
        file,
        startLine: Number.isFinite(start) ? start : 1,
        endLine: Number.isFinite(end) ? end : 1,
      });

      return snippet === null ? this.error(404, "not_found", "File not found in commit") : this.json(200, snippet);
    }

    const findingDraftMatch = /^\/api\/findings\/([^/]+)\/draft$/.exec(pathname);

    if (findingDraftMatch !== null && method === "GET") {
      const findingId = decodeURIComponent(findingDraftMatch[1]!);

      return this.json(200, commentPoster.buildFindingDraft(findingId));
    }

    const findingCommentMatch = /^\/api\/findings\/([^/]+)\/comments$/.exec(pathname);

    if (findingCommentMatch !== null && method === "POST") {
      const findingId = decodeURIComponent(findingCommentMatch[1]!);
      const found = runRepo.getFinding(findingId);

      if (found === null) return this.error(404, "not_found", "Finding not found");

      const project = projectRepo.getProject(found.run.project_id, defaultsRepo.getPresence());

      if (project === null) return this.error(404, "not_found", "Project not found");

      const body = await this.readJsonBody<FindingCommentRequest>(request);

      if (!body.ok) return body.response;

      const posted = await commentPoster.postFindingComment(project, findingId, body.data);

      return this.json(201, posted);
    }

    const reconcileMatch = /^\/api\/comments\/([^/]+)\/reconcile$/.exec(pathname);

    if (reconcileMatch !== null && method === "POST") {
      const commentId = decodeURIComponent(reconcileMatch[1]!);
      const existing = commentRepo.getById(commentId);

      if (existing === null) return this.error(404, "not_found", "Comment not found");

      const project = projectRepo.getProject(existing.projectId, defaultsRepo.getPresence());

      if (project === null) return this.error(404, "not_found", "Project not found");

      return this.json(200, await commentPoster.reconcile(project, commentId));
    }

    if (method === "GET" && pathname === "/api/defaults") {
      return this.json(200, defaultsRepo.getBundle());
    }

    if (method === "POST" && pathname === "/api/defaults/config/validate") {
      const body = await this.readJsonBody<{ yaml?: unknown }>(request);

      if (!body.ok) return body.response;

      const yaml = typeof body.data.yaml === "string" ? body.data.yaml : "";

      return this.json(200, await configValidator.validate(yaml));
    }

    if (method === "PUT" && pathname === "/api/defaults/config") {
      const body = await this.readJsonBody<{ yaml?: unknown; enabled?: unknown }>(request);

      if (!body.ok) return body.response;

      const yaml = typeof body.data.yaml === "string" ? body.data.yaml : "";
      const enabled = body.data.enabled !== false;
      const validation = await configValidator.validate(yaml);

      if (!validation.valid) {
        return this.error(422, "invalid_config", validation.schemaProblems.join("; "), validation);
      }

      const saved = defaultsRepo.saveConfig(yaml, enabled);

      return this.json(200, { ...saved, setupProblems: validation.setupProblems });
    }

    if (method === "PUT" && pathname === "/api/defaults/review-md") {
      const body = await this.readJsonBody<{ content?: unknown; enabled?: unknown }>(request);

      if (!body.ok) return body.response;

      const content = typeof body.data.content === "string" ? body.data.content : "";

      if (content.length > 40_000) {
        return this.error(422, "too_large", "REVIEW.md must be at most 40,000 characters");
      }

      const enabled = body.data.enabled !== false;

      return this.json(200, defaultsRepo.saveReviewMd(content, enabled));
    }

    if (method === "POST" && pathname === "/api/defaults/skills") {
      const body = await this.readJsonBody<{ name?: unknown; description?: unknown; body?: unknown; enabled?: unknown }>(
        request,
      );

      if (!body.ok) return body.response;

      const input = {
        name: typeof body.data.name === "string" ? body.data.name.trim() : "",
        description: typeof body.data.description === "string" ? body.data.description.trim() : "",
        body: typeof body.data.body === "string" ? body.data.body : "",
        enabled: body.data.enabled !== false,
      };

      const problems = SkillComposer.validateSkillInput(input);

      if (problems.length > 0) return this.error(422, "invalid_skill", problems.join("; "), { problems });

      try {
        return this.json(201, defaultsRepo.createSkill(input));
      } catch (error) {
        return this.error(409, "duplicate_skill", error instanceof Error ? error.message : String(error));
      }
    }

    const skillMatch = /^\/api\/defaults\/skills\/([^/]+)$/.exec(pathname);

    if (skillMatch !== null) {
      const id = decodeURIComponent(skillMatch[1]!);

      if (method === "PUT") {
        const body = await this.readJsonBody<{ name?: unknown; description?: unknown; body?: unknown; enabled?: unknown }>(
          request,
        );

        if (!body.ok) return body.response;

        const input = {
          name: typeof body.data.name === "string" ? body.data.name.trim() : "",
          description: typeof body.data.description === "string" ? body.data.description.trim() : "",
          body: typeof body.data.body === "string" ? body.data.body : "",
          enabled: body.data.enabled !== false,
        };

        const problems = SkillComposer.validateSkillInput(input);

        if (problems.length > 0) return this.error(422, "invalid_skill", problems.join("; "), { problems });

        const updated = defaultsRepo.updateSkill(id, input);

        return updated === null ? this.error(404, "not_found", "Skill not found") : this.json(200, updated);
      }

      if (method === "DELETE") {
        const deleted = defaultsRepo.deleteSkill(id);

        return deleted
          ? new Response(null, { status: 204, headers: this.sessionGuard.securityHeaders() })
          : this.error(404, "not_found", "Skill not found");
      }
    }

    if (method === "POST" && pathname === "/api/defaults/mcp") {
      const body = await this.readJsonBody<{
        name?: unknown;
        url?: unknown;
        tokenEnv?: unknown;
        tools?: unknown;
        enabled?: unknown;
      }>(request);

      if (!body.ok) return body.response;

      const tools =
        Array.isArray(body.data.tools)
          ? body.data.tools.filter((item): item is string => typeof item === "string" && item.trim() !== "")
          : null;

      const input = {
        name: typeof body.data.name === "string" ? body.data.name.trim() : "",
        url: typeof body.data.url === "string" ? body.data.url.trim() : "",
        tokenEnv: typeof body.data.tokenEnv === "string" && body.data.tokenEnv.trim() !== "" ? body.data.tokenEnv.trim() : null,
        tools,
        enabled: body.data.enabled === true,
      };

      const problems = McpComposer.validateServerInput(input);

      if (problems.length > 0) return this.error(422, "invalid_mcp", problems.join("; "), { problems });

      try {
        return this.json(201, defaultsRepo.createMcpServer(input));
      } catch (error) {
        return this.error(409, "duplicate_mcp", error instanceof Error ? error.message : String(error));
      }
    }

    const mcpMatch = /^\/api\/defaults\/mcp\/([^/]+)$/.exec(pathname);

    if (mcpMatch !== null) {
      const id = decodeURIComponent(mcpMatch[1]!);

      if (method === "PUT") {
        const body = await this.readJsonBody<{
          name?: unknown;
          url?: unknown;
          tokenEnv?: unknown;
          tools?: unknown;
          enabled?: unknown;
        }>(request);

        if (!body.ok) return body.response;

        const tools =
          Array.isArray(body.data.tools)
            ? body.data.tools.filter((item): item is string => typeof item === "string" && item.trim() !== "")
            : null;

        const input = {
          name: typeof body.data.name === "string" ? body.data.name.trim() : "",
          url: typeof body.data.url === "string" ? body.data.url.trim() : "",
          tokenEnv: typeof body.data.tokenEnv === "string" && body.data.tokenEnv.trim() !== "" ? body.data.tokenEnv.trim() : null,
          tools,
          enabled: body.data.enabled === true,
        };

        const problems = McpComposer.validateServerInput(input);

        if (problems.length > 0) return this.error(422, "invalid_mcp", problems.join("; "), { problems });

        const updated = defaultsRepo.updateMcpServer(id, input);

        return updated === null ? this.error(404, "not_found", "MCP server not found") : this.json(200, updated);
      }

      if (method === "DELETE") {
        const deleted = defaultsRepo.deleteMcpServer(id);

        return deleted
          ? new Response(null, { status: 204, headers: this.sessionGuard.securityHeaders() })
          : this.error(404, "not_found", "MCP server not found");
      }
    }

    if (method === "GET" && pathname === "/api/secrets") {
      const mcpTokenEnvs = defaultsRepo
        .listMcpServers()
        .map((server) => server.tokenEnv)
        .filter((env): env is string => env !== null);

      return this.json(200, secrets.list(mcpTokenEnvs));
    }

    const secretMatch = /^\/api\/secrets\/([^/]+)$/.exec(pathname);

    if (secretMatch !== null) {
      const name = decodeURIComponent(secretMatch[1]!);

      if (!SecretStore.isValidName(name)) {
        return this.error(400, "invalid_secret_name", "Secret variable name must be uppercase letters, digits, underscores");
      }

      if (method === "PUT") {
        const body = await this.readJsonBody<{ value?: unknown }>(request);

        if (!body.ok) return body.response;

        const value = typeof body.data.value === "string" ? body.data.value : "";

        if (value === "") return this.error(400, "empty_secret", "Secret value must not be empty");

        secrets.set(name, value);

        return new Response(null, { status: 204, headers: this.sessionGuard.securityHeaders() });
      }

      if (method === "DELETE") {
        secrets.delete(name);

        return new Response(null, { status: 204, headers: this.sessionGuard.securityHeaders() });
      }
    }

    return this.error(404, "not_found", `Unknown route: ${method} ${pathname}`);
  }

  private async scanRoot(rootId: string): Promise<void> {
    const { projectRepo, settingsRepo, scanner, doctor, events } = this.deps;
    const root = projectRepo.getRoot(rootId);

    if (root === null) return;

    const settings = settingsRepo.getAll();
    const knownHosts = await doctor.knownHosts();
    const scannedAt = new Date().toISOString();

    const result = await scanner.scan(root.path, {
      maxDepth: root.maxDepth,
      nested: root.nested,
      skipDirectories: settings.skipDirectories,
      knownHosts,
      onFound: (found) => {
        events.emit({ type: "scan.progress", rootId, found, done: false });
      },
    });

    const presentIds = new Set<string>();

    for (const repo of result.repositories) {
      const id = projectRepo.upsertProject({
        rootId,
        path: repo.path,
        commonDir: repo.commonDir,
        name: repo.name,
        platform: repo.platform,
        host: repo.host,
        remotePath: repo.remotePath,
        defaultBranch: repo.defaultBranch,
        currentBranch: repo.currentBranch,
        isShallow: repo.isShallow,
        isPartial: repo.isPartial,
        isSubmodule: repo.isSubmodule,
        inspection: repo.inspection,
        scannedAt,
      });

      presentIds.add(id);
    }

    projectRepo.markMissingForRoot(rootId, presentIds);
    projectRepo.recordRootScan(rootId, scannedAt, result.problems);
    events.emit({ type: "scan.progress", rootId, found: result.repositories.length, done: true });
  }

  private async readJsonBody<T>(
    request: Request,
  ): Promise<{ readonly ok: true; readonly data: T } | { readonly ok: false; readonly response: Response }> {
    const contentLength = request.headers.get("content-length");

    if (contentLength !== null && Number.parseInt(contentLength, 10) > SessionGuard.MAX_BODY_BYTES) {
      return {
        ok: false,
        response: this.error(413, "payload_too_large", "Request body exceeds 1 MB limit"),
      };
    }

    const buffer = await request.arrayBuffer();

    if (buffer.byteLength > SessionGuard.MAX_BODY_BYTES) {
      return {
        ok: false,
        response: this.error(413, "payload_too_large", "Request body exceeds 1 MB limit"),
      };
    }

    if (buffer.byteLength === 0) {
      return { ok: true, data: {} as T };
    }

    try {
      const parsed = JSON.parse(new TextDecoder().decode(buffer)) as T;

      return { ok: true, data: parsed };
    } catch {
      return {
        ok: false,
        response: this.error(400, "invalid_json", "Request body must be valid JSON"),
      };
    }
  }

  private json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: this.sessionGuard.securityHeaders("application/json; charset=utf-8"),
    });
  }

  private error(status: number, code: string, message: string, details?: unknown): Response {
    return this.json(status, {
      error: {
        code,
        message,
        ...(details === undefined ? {} : { details }),
      },
    });
  }
}
