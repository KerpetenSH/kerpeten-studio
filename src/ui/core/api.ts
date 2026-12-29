import type {
  ApiError,
  CachedDiscussions,
  DefaultMcpServer,
  DefaultsBundle,
  DefaultSkill,
  DiscussionThread,
  EffectiveSetup,
  FindingCommentRequest,
  FindingDraft,
  GeneralCommentRequest,
  LineCommentRequest,
  LogLine,
  MrHistory,
  MergeRequestChanges,
  MergeRequestList,
  PostedComment,
  ProjectDetail,
  ProjectSettings,
  ProjectSummary,
  ReviewRunDetail,
  ReviewRunSummary,
  RootRecord,
  SecretInfo,
  StartRunRequest,
  StudioSettings,
  SystemStatus,
} from "../../shared/types/api.ts";

export class ApiFailure extends Error {
  public readonly status: number;

  public readonly code: string;

  public readonly details?: unknown;

  public constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class StudioApi {
  private static readonly SESSION_KEY = "kerpeten-studio-token";

  private token: string | null = null;

  public async initSession(): Promise<boolean> {
    const url = new URL(window.location.href);
    const nonce = url.searchParams.get("token");

    if (nonce !== null && nonce !== "") {
      url.searchParams.delete("token");
      window.history.replaceState(null, "", url.pathname + url.hash);

      const res = await fetch("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nonce }),
      });

      if (res.ok) {
        const data = (await res.json()) as { token: string };

        this.token = data.token;
        sessionStorage.setItem(StudioApi.SESSION_KEY, data.token);

        return true;
      }
    }

    const stored = sessionStorage.getItem(StudioApi.SESSION_KEY);

    if (stored !== null && stored !== "") {
      this.token = stored;

      return true;
    }

    return false;
  }

  public getSessionToken(): string | null {
    return this.token;
  }

  public getSystem(refresh = false): Promise<SystemStatus> {
    return this.request("GET", `/api/system${refresh ? "?refresh=1" : ""}`);
  }

  public getSettings(): Promise<StudioSettings> {
    return this.request("GET", "/api/settings");
  }

  public patchSettings(patch: Partial<StudioSettings>): Promise<StudioSettings> {
    return this.request("PATCH", "/api/settings", patch);
  }

  public browseDirectories(path?: string): Promise<{ path: string; parent: string | null; directories: string[] }> {
    const qs = path ? `?path=${encodeURIComponent(path)}` : "";

    return this.request("GET", `/api/fs/directories${qs}`);
  }

  public openExternal(projectId: string, url: string): Promise<void> {
    return this.request("POST", "/api/open-external", { projectId, url });
  }

  public listRoots(): Promise<RootRecord[]> {
    return this.request("GET", "/api/roots");
  }

  public addRoot(input: { path: string; maxDepth: number; nested: boolean }): Promise<RootRecord> {
    return this.request("POST", "/api/roots", input);
  }

  public deleteRoot(id: string): Promise<void> {
    return this.request("DELETE", `/api/roots/${encodeURIComponent(id)}`);
  }

  public scanRoot(id: string): Promise<{ scanId: string; root: RootRecord }> {
    return this.request("POST", `/api/roots/${encodeURIComponent(id)}/scan`);
  }

  public listProjects(includeHidden = false): Promise<ProjectSummary[]> {
    return this.request("GET", `/api/projects${includeHidden ? "?hidden=1" : ""}`);
  }

  public getProject(id: string): Promise<ProjectDetail> {
    return this.request("GET", `/api/projects/${encodeURIComponent(id)}`);
  }

  public patchProject(id: string, patch: { hidden?: boolean; platformOverride?: "github" | "gitlab" | null }): Promise<ProjectDetail> {
    return this.request("PATCH", `/api/projects/${encodeURIComponent(id)}`, patch);
  }

  public saveProjectSettings(
    id: string,
    settings: Pick<ProjectSettings, "configMode" | "configOverrideYaml" | "reviewMdMode" | "skillsMode" | "mcpMode">,
  ): Promise<ProjectSettings> {
    return this.request("PUT", `/api/projects/${encodeURIComponent(id)}/settings`, settings);
  }

  public getEffectiveSetup(projectId: string): Promise<EffectiveSetup> {
    return this.request("GET", `/api/projects/${encodeURIComponent(projectId)}/effective`);
  }

  public trustEndpoint(projectId: string, variable: string, url: string): Promise<void> {
    return this.request("POST", `/api/projects/${encodeURIComponent(projectId)}/trust`, { variable, url });
  }

  public untrustEndpoint(projectId: string, variable: string, url: string): Promise<void> {
    return this.request("DELETE", `/api/projects/${encodeURIComponent(projectId)}/trust`, { variable, url });
  }

  public getCachedMergeRequests(projectId: string, signal?: AbortSignal): Promise<MergeRequestList> {
    return this.request(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/merge-requests?cache=1`,
      undefined,
      signal,
    );
  }

  public listMergeRequests(projectId: string, refresh = false, signal?: AbortSignal): Promise<MergeRequestList> {
    return this.request(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/merge-requests${refresh ? "?refresh=1" : ""}`,
      undefined,
      signal,
    );
  }

  public getCachedMergeRequestChanges(
    projectId: string,
    mrNumber: number,
    signal?: AbortSignal,
  ): Promise<MergeRequestChanges | undefined> {
    return this.request(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/merge-requests/${mrNumber}/changes?cache=1`,
      undefined,
      signal,
    );
  }

  public getMergeRequestChanges(
    projectId: string,
    mrNumber: number,
    refresh = false,
    signal?: AbortSignal,
  ): Promise<MergeRequestChanges> {
    return this.request(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/merge-requests/${mrNumber}/changes${refresh ? "?refresh=1" : ""}`,
      undefined,
      signal,
    );
  }

  public markViewed(projectId: string, number: number, headSha: string, path: string, viewed: boolean): Promise<void> {
    return this.request("PUT", `/api/projects/${encodeURIComponent(projectId)}/merge-requests/${number}/changes`,
      { headSha, path, viewed });
  }

  public postLineComment(projectId: string, mrNumber: number, input: LineCommentRequest): Promise<PostedComment> {
    return this.request(
      "POST",
      `/api/projects/${encodeURIComponent(projectId)}/merge-requests/${mrNumber}/line-comments`,
      input,
    );
  }

  public getCommits(projectId: string, number: number): Promise<MrHistory> {
    return this.request("GET", `/api/projects/${encodeURIComponent(projectId)}/merge-requests/${number}/commits`);
  }

  public getCachedDiscussions(projectId: string, mrNumber: number, signal?: AbortSignal): Promise<CachedDiscussions> {
    return this.request(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/merge-requests/${mrNumber}/discussions?cache=1`,
      undefined,
      signal,
    );
  }

  public getDiscussions(
    projectId: string,
    mrNumber: number,
    refresh = false,
    signal?: AbortSignal,
  ): Promise<DiscussionThread[]> {
    return this.request(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/merge-requests/${mrNumber}/discussions${refresh ? "?refresh=1" : ""}`,
      undefined,
      signal,
    );
  }

  public postGeneralComment(
    projectId: string,
    mrNumber: number,
    input: GeneralCommentRequest,
  ): Promise<PostedComment> {
    return this.request("POST", `/api/projects/${encodeURIComponent(projectId)}/merge-requests/${mrNumber}/comments`, input);
  }

  public startRun(projectId: string, mrNumber: number, input: StartRunRequest): Promise<ReviewRunSummary> {
    return this.request("POST", `/api/projects/${encodeURIComponent(projectId)}/merge-requests/${mrNumber}/runs`, input);
  }

  public listRuns(projectId?: string, signal?: AbortSignal): Promise<ReviewRunSummary[]> {
    const qs = projectId ? `?project=${encodeURIComponent(projectId)}` : "";

    return this.request("GET", `/api/runs${qs}`, undefined, signal);
  }

  public getRun(runId: string, signal?: AbortSignal): Promise<ReviewRunDetail> {
    return this.request("GET", `/api/runs/${encodeURIComponent(runId)}`, undefined, signal);
  }

  public getRunLogs(runId: string, after = 0, signal?: AbortSignal): Promise<LogLine[]> {
    return this.request("GET", `/api/runs/${encodeURIComponent(runId)}/logs?after=${after}`, undefined, signal);
  }

  public cancelRun(runId: string): Promise<void> {
    return this.request("POST", `/api/runs/${encodeURIComponent(runId)}/cancel`);
  }

  public getFindingDraft(findingId: string): Promise<FindingDraft> {
    return this.request("GET", `/api/findings/${encodeURIComponent(findingId)}/draft`);
  }

  public postFindingComment(findingId: string, input: FindingCommentRequest): Promise<PostedComment> {
    return this.request("POST", `/api/findings/${encodeURIComponent(findingId)}/comments`, input);
  }

  public reconcileComment(commentId: string): Promise<PostedComment> {
    return this.request("POST", `/api/comments/${encodeURIComponent(commentId)}/reconcile`);
  }

  public getDefaults(): Promise<DefaultsBundle> {
    return this.request("GET", "/api/defaults");
  }

  public validateDefaultConfig(
    yaml: string,
  ): Promise<{ valid: boolean; schemaProblems: string[]; setupProblems: string[] }> {
    return this.request("POST", "/api/defaults/config/validate", { yaml });
  }

  public saveDefaultConfig(
    yaml: string,
    enabled: boolean,
  ): Promise<{ yaml: string; enabled: boolean; updatedAt: string; setupProblems: string[] }> {
    return this.request("PUT", "/api/defaults/config", { yaml, enabled });
  }

  public saveDefaultReviewMd(
    content: string,
    enabled: boolean,
  ): Promise<{ content: string; enabled: boolean; updatedAt: string }> {
    return this.request("PUT", "/api/defaults/review-md", { content, enabled });
  }

  public createSkill(input: { name: string; description: string; body: string; enabled: boolean }): Promise<DefaultSkill> {
    return this.request("POST", "/api/defaults/skills", input);
  }

  public updateSkill(
    id: string,
    input: { name: string; description: string; body: string; enabled: boolean },
  ): Promise<DefaultSkill> {
    return this.request("PUT", `/api/defaults/skills/${encodeURIComponent(id)}`, input);
  }

  public deleteSkill(id: string): Promise<void> {
    return this.request("DELETE", `/api/defaults/skills/${encodeURIComponent(id)}`);
  }

  public createMcpServer(input: {
    name: string;
    url: string;
    tokenEnv: string | null;
    tools: string[] | null;
    enabled: boolean;
  }): Promise<DefaultMcpServer> {
    return this.request("POST", "/api/defaults/mcp", input);
  }

  public updateMcpServer(
    id: string,
    input: {
      name: string;
      url: string;
      tokenEnv: string | null;
      tools: string[] | null;
      enabled: boolean;
    },
  ): Promise<DefaultMcpServer> {
    return this.request("PUT", `/api/defaults/mcp/${encodeURIComponent(id)}`, input);
  }

  public deleteMcpServer(id: string): Promise<void> {
    return this.request("DELETE", `/api/defaults/mcp/${encodeURIComponent(id)}`);
  }

  public listSecrets(): Promise<SecretInfo[]> {
    return this.request("GET", "/api/secrets");
  }

  public setSecret(name: string, value: string): Promise<void> {
    return this.request("PUT", `/api/secrets/${encodeURIComponent(name)}`, { value });
  }

  public deleteSecret(name: string): Promise<void> {
    return this.request("DELETE", `/api/secrets/${encodeURIComponent(name)}`);
  }

  private async request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const headers: Record<string, string> = {};

    if (this.token !== null) headers.Authorization = `Bearer ${this.token}`;

    if (body !== undefined) headers["Content-Type"] = "application/json";

    const response = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });

    if (response.status === 204) return undefined as T;

    const text = await response.text();
    let parsed: unknown = null;

    if (text !== "") {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (!response.ok) {
      const apiErr = parsed as ApiError | null;

      throw new ApiFailure(
        response.status,
        apiErr?.error?.code ?? "http_error",
        apiErr?.error?.message ?? `Request failed with status ${response.status}`,
        apiErr?.error?.details,
      );
    }

    return parsed as T;
  }
}
