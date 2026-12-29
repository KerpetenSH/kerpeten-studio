export type PlatformKind = "github" | "gitlab" | "unknown";

export type KnownPlatform = "github" | "gitlab";

export type ConfigMode = "fill" | "project" | "studio";

export type ReviewMdMode = "fallback" | "project" | "studio" | "append";

export type SkillsMode = "fallback" | "project" | "merge";

export type McpMode = "fallback" | "project" | "merge";

export type Origin = "project" | "studio" | "override" | "computed" | "kerpeten_default";

export type RunState =
  | "queued"
  | "preparing"
  | "running"
  | "succeeded"
  | "partial"
  | "failed"
  | "cancelled"
  | "interrupted";

export type PiecePresence = "base" | "worktree_only" | "missing";

export interface ApiError {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly details?: unknown;
  };
}

export interface StudioSettings {
  readonly theme: "dark" | "light";
  readonly kerpetenBin: string | null;
  readonly windowRenderer: string | null;
  readonly skipDirectories: readonly string[];
}

export interface ToolCheck {
  readonly name: string;
  readonly available: boolean;
  readonly version: string | null;
  readonly path: string | null;
  readonly detail: string | null;
  readonly ok: boolean;
}

export interface SystemStatus {
  readonly appVersion: string;
  readonly platform: string;
  readonly tools: readonly ToolCheck[];
  readonly accounts: {
    readonly github: readonly { readonly host: string; readonly account: string | null; readonly loggedIn: boolean }[];
    readonly gitlab: readonly { readonly host: string; readonly account: string | null; readonly loggedIn: boolean }[];
    readonly chatgpt: { readonly loggedIn: boolean; readonly detail: string | null };
  };
  readonly problems: readonly string[];
}

export interface RootRecord {
  readonly id: string;
  readonly path: string;
  readonly maxDepth: number;
  readonly nested: boolean;
  readonly lastScanAt: string | null;
  readonly lastScanProblems: readonly string[];
  readonly createdAt: string;
}

export interface ProjectInspection {
  readonly config: PiecePresence;
  readonly reviewMd: PiecePresence;
  readonly agentsFiles: readonly string[];
  readonly skills: PiecePresence;
  readonly skillCount: number;
  readonly mcp: PiecePresence;
  readonly mcpCount: number;
  readonly configParseError: string | null;
  readonly baseRef: string | null;
}

export interface ProjectSettings {
  readonly projectId: string;
  readonly configMode: ConfigMode;
  readonly configOverrideYaml: string | null;
  readonly reviewMdMode: ReviewMdMode;
  readonly skillsMode: SkillsMode;
  readonly mcpMode: McpMode;
  readonly updatedAt: string;
}

export interface TrustedEndpoint {
  readonly projectId: string;
  readonly variable: string;
  readonly url: string;
  readonly createdAt: string;
}

export interface ProjectSummary {
  readonly id: string;
  readonly rootId: string | null;
  readonly path: string;
  readonly commonDir: string;
  readonly name: string;
  readonly platform: PlatformKind;
  readonly platformOverride: KnownPlatform | null;
  readonly effectivePlatform: PlatformKind;
  readonly host: string | null;
  readonly remotePath: string | null;
  readonly defaultBranch: string | null;
  readonly currentBranch: string | null;
  readonly isShallow: boolean;
  readonly isPartial: boolean;
  readonly isSubmodule: boolean;
  readonly inspection: ProjectInspection;
  readonly openMrCount: number | null;
  readonly hidden: boolean;
  readonly missing: boolean;
  readonly scannedAt: string;
  readonly sourceLabels: {
    readonly config: "project" | "studio" | "merged" | "missing";
    readonly reviewMd: "project" | "studio" | "merged" | "agents" | "missing";
    readonly skills: "project" | "studio" | "merged" | "missing";
    readonly mcp: "project" | "studio" | "merged" | "missing";
  };
}

export interface ProjectDetail extends ProjectSummary {
  readonly settings: ProjectSettings;
  readonly trustedEndpoints: readonly TrustedEndpoint[];
}

export interface MergeRequestRecord {
  readonly projectId: string;
  readonly number: number;
  readonly title: string;
  readonly description: string;
  readonly author: string | null;
  readonly state: "open" | "closed" | "merged";
  readonly draft: boolean;
  readonly sourceBranch: string;
  readonly targetBranch: string;
  readonly headSha: string;
  readonly baseSha: string | null;
  readonly webUrl: string;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly changedFiles: number | null;
  readonly detailsHeadSha: string | null;
  readonly platformUpdatedAt: string;
  readonly fetchedAt: string;
  readonly latestRun: ReviewRunSummary | null;
}

export interface MergeRequestList {
  readonly items: readonly MergeRequestRecord[];
  readonly fetchedAt: string | null;
  readonly stale: boolean;
  readonly problem: string | null;
  readonly sizeProblem: string | null;
}

export type ChangedFileStatus = "added" | "modified" | "deleted" | "renamed" | "copied";

export type PatchOmission = "binary" | "no_text" | "collapsed" | "too_large";

export interface ChangedFile {
  readonly path: string;
  readonly oldPath: string | null;
  readonly status: ChangedFileStatus;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly patch: string | null;
  readonly omitted: PatchOmission | null;
}

export interface MergeRequestChanges {
  readonly viewedFiles?: readonly string[];
  readonly stale?: boolean;
  readonly mr: MergeRequestRecord;
  readonly files: readonly ChangedFile[];
  readonly fetchedAt: string;
}

export interface CachedDiscussions {
  readonly threads: readonly DiscussionThread[];
  readonly fetchedAt: string | null;
  readonly stale: boolean;
}

export interface MrCommit {
  readonly sha: string;
  readonly message: string;
  readonly author: string;
  readonly date: string;
  readonly url: string;
  readonly parents: readonly string[];
}

export interface MrHistory {
  readonly commits: readonly MrCommit[];
  readonly review: { sha: string; date: string } | null;
}

export interface DiscussionNote {
  readonly id: string;
  readonly ref: string;
  readonly kind: "line" | "general";
  readonly author: string | null;
  readonly body: string;
  readonly file: string | null;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly createdAt: string | null;
  readonly url: string | null;
}

export interface DiscussionThread {
  readonly id: string;
  readonly kind: "line" | "general";
  readonly file: string | null;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly resolved: boolean | null;
  readonly notes: readonly DiscussionNote[];
}

export interface RoleAttribution {
  readonly provider: string;
  readonly model: string;
  readonly effort: string | null;
  readonly profile: string | null;
  readonly baseUrl: string | null;
  readonly origin: Origin;
}

export interface RunAttribution {
  readonly kerpetenVersion: string;
  readonly reviewer: RoleAttribution;
  readonly judge: RoleAttribution;
  readonly guide: RoleAttribution | null;
  readonly configKeys: Readonly<Record<string, Origin>>;
  readonly configHash: string | null;
  readonly reviewMd: {
    readonly origin: Origin | "agents_files" | "none";
    readonly digest: string | null;
  };
  readonly skills: readonly {
    readonly name: string;
    readonly origin: Origin;
    readonly digest: string;
  }[];
  readonly mcp: readonly {
    readonly name: string;
    readonly url: string;
    readonly origin: Origin;
  }[];
}

export interface EffectiveSetup {
  readonly projectId: string;
  readonly targetRef: string | null;
  readonly attribution: RunAttribution | null;
  readonly effectiveConfigYaml: string | null;
  readonly effectiveReviewMd: string | null;
  readonly untrustedEndpoints: readonly { readonly variable: string; readonly url: string; readonly source: string }[];
  readonly problems: readonly string[];
  readonly warnings: readonly string[];
}

export interface ReviewRunSummary {
  readonly id: string;
  readonly projectId: string;
  readonly projectName?: string;
  readonly mrNumber: number;
  readonly mrTitle: string;
  readonly headSha: string;
  readonly baseSha: string;
  readonly state: RunState;
  readonly phase: string | null;
  readonly fullReview: boolean;
  readonly kerpetenVersion: string;
  readonly reviewerProvider: string | null;
  readonly reviewerModel: string | null;
  readonly reviewerEffort: string | null;
  readonly reviewerProfile: string | null;
  readonly judgeProvider: string | null;
  readonly judgeModel: string | null;
  readonly judgeEffort: string | null;
  readonly guideProvider: string | null;
  readonly guideModel: string | null;
  readonly guideEffort: string | null;
  readonly findingCount: number | null;
  readonly highestScore: number | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly failureReason: string | null;
  readonly failureMessage: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

export interface SnippetLine {
  readonly number: number;
  readonly text: string;
  readonly change: "added" | "context";
}

export interface Snippet {
  readonly file: string;
  readonly headSha: string;
  readonly firstLine: number;
  readonly lines: readonly SnippetLine[];
  readonly truncated: boolean;
}

export interface PostedComment {
  readonly id: string;
  readonly requestId: string;
  readonly projectId: string;
  readonly mrNumber: number;
  readonly runId: string | null;
  readonly findingId: string | null;
  readonly fingerprint: string | null;
  readonly kind: "line" | "general";
  readonly source: "finding" | "edited" | "custom" | "general";
  readonly body: string;
  readonly file: string | null;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly headSha: string;
  readonly state: "sending" | "posted" | "failed" | "unknown";
  readonly ref: string | null;
  readonly url: string | null;
  readonly error: string | null;
  readonly createdAt: string;
  readonly postedAt: string | null;
}

export interface RunFindingRecord {
  readonly id: string;
  readonly runId: string;
  readonly position: number;
  readonly fingerprint: string;
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly category: string;
  readonly title: string;
  readonly priority: string | null;
  readonly score: number | null;
  readonly verdict: string | null;
  readonly action: string;
  readonly extraReview: string | null;
  readonly finding: Record<string, unknown>;
  readonly plannedBody: string | null;
  readonly marker: string;
  readonly commentable: boolean;
  readonly citesStudioRules: boolean;
  readonly snippet: Snippet | null;
  readonly posted: PostedComment | null;
}

export interface UsageEntry {
  readonly role?: string;
  readonly stage?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly cache_read_input_tokens?: number;
  readonly cache_write_input_tokens?: number;
  readonly calls?: number;
  readonly duration_ms?: number;
  readonly [key: string]: unknown;
}

export interface ReviewRunDetail extends ReviewRunSummary {
  readonly extraContext: string | null;
  readonly attribution: RunAttribution | null;
  readonly effectiveConfig: Record<string, unknown> | null;
  readonly effectiveReviewMd: string | null;
  readonly configHash: string | null;
  readonly exitCode: number | null;
  readonly reviewJson: Record<string, unknown> | null;
  readonly findings: readonly RunFindingRecord[];
  readonly postedComments: readonly PostedComment[];
  readonly summaryBody: string | null;
  readonly summaryBodyWithoutMarker: string | null;
  readonly usage: readonly UsageEntry[];
}

export interface LogLine {
  readonly seq: number;
  readonly at: string;
  readonly kind: "studio" | "log" | "notice";
  readonly level: string | null;
  readonly text: string;
}

export interface DefaultSkill {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly enabled: boolean;
  readonly updatedAt: string;
}

export interface DefaultMcpServer {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly tokenEnv: string | null;
  readonly tools: readonly string[] | null;
  readonly position: number;
  readonly enabled: boolean;
  readonly updatedAt: string;
}

export interface DefaultsBundle {
  readonly config: {
    readonly yaml: string;
    readonly enabled: boolean;
    readonly updatedAt: string | null;
  };
  readonly reviewMd: {
    readonly content: string;
    readonly enabled: boolean;
    readonly updatedAt: string | null;
  };
  readonly skills: readonly DefaultSkill[];
  readonly mcpServers: readonly DefaultMcpServer[];
}

export interface SecretInfo {
  readonly name: string;
  readonly set: boolean;
  readonly source: "env" | "file" | "unset";
}

export interface RunOverrideInput {
  readonly reviewerProvider?: string;
  readonly reviewerModel?: string;
  readonly reviewerEffort?: string | null;
  readonly reviewerProfile?: "normal" | "heavy" | null;
  readonly judgeProvider?: string;
  readonly judgeModel?: string;
  readonly judgeEffort?: string | null;
}

export interface StartRunRequest {
  readonly full?: boolean;
  readonly extraContext?: string;
  readonly overrides?: RunOverrideInput;
}

export interface FindingCommentRequest {
  readonly requestId: string;
  readonly mode: "as_is" | "edited" | "custom";
  readonly body?: string;
  readonly startLine?: number;
  readonly endLine?: number;
  readonly keepMarker?: boolean;
  readonly allowOutdatedHead?: boolean;
  readonly asGeneral?: boolean;
}

export interface GeneralCommentRequest {
  readonly requestId: string;
  readonly body: string;
  readonly runId?: string;
}

export interface LineCommentRequest {
  readonly requestId: string;
  readonly headSha: string;
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly body: string;
}

export interface FindingDraft {
  readonly findingId: string;
  readonly body: string;
  readonly marker: string;
  readonly commentable: boolean;
  readonly hints: readonly string[];
}

export type StudioEvent =
  | { readonly type: "run.state"; readonly runId: string; readonly state: RunState; readonly phase: string | null }
  | { readonly type: "run.log"; readonly runId: string; readonly lines: readonly LogLine[] }
  | { readonly type: "scan.progress"; readonly rootId: string; readonly found: number; readonly done: boolean }
  | { readonly type: "mrs.updated"; readonly projectId: string }
  | { readonly type: "comment.updated"; readonly comment: PostedComment }
  | { readonly type: "resync" };
