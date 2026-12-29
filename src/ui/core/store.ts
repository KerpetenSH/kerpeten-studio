import type {
  DefaultsBundle,
  DiscussionThread,
  LogLine,
  MergeRequestChanges,
  MergeRequestRecord,
  ProjectSummary,
  ReviewRunDetail,
  ReviewRunSummary,
  RootRecord,
  SecretInfo,
  StudioSettings,
  SystemStatus,
} from "../../shared/types/api.ts";

export type RouteView = "projects" | "mrs" | "mr" | "runs" | "result" | "defaults";

export type MrTab = "commits" | "changes" | "discussion" | "reviews";

export interface ActiveMr {
  readonly projectId: string;
  readonly number: number;
}

export type DefaultsTab = "config" | "review-md" | "skills" | "mcp" | "secrets";

export interface AppState {
  readonly view: RouteView;
  readonly defaultsTab: DefaultsTab;
  readonly theme: "dark" | "light";
  readonly system: SystemStatus | null;
  readonly settings: StudioSettings | null;
  readonly roots: readonly RootRecord[];
  readonly projects: readonly ProjectSummary[];
  readonly activeProjectId: string | null;
  readonly mergeRequests: readonly MergeRequestRecord[];
  readonly mrFetchedAt: string | null;
  readonly mrStale: boolean;
  readonly mrProblem: string | null;
  readonly mrLoading: boolean;
  readonly runs: readonly ReviewRunSummary[];
  readonly activeRunId: string | null;
  readonly activeRunDetail: ReviewRunDetail | null;
  readonly activeRunLogs: readonly LogLine[];
  readonly discussions: readonly DiscussionThread[];
  readonly discussionsKey: string | null;
  readonly discussionsFetchedAt: string | null;
  readonly discussionsStale: boolean;
  readonly discussionsLoading: boolean;
  readonly discussionsProblem: string | null;
  readonly activeMr: ActiveMr | null;
  readonly mrTab: MrTab;
  readonly mrChanges: MergeRequestChanges | null;
  readonly mrChangesStale: boolean;
  readonly mrChangesLoading: boolean;
  readonly mrChangesProblem: string | null;
  readonly mrSizeProblem: string | null;
  readonly defaults: DefaultsBundle | null;
  readonly secrets: readonly SecretInfo[];
  readonly toast: string;
}

function readStorage(key: string): string | null {
  return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
}

function makeInitialState(): AppState {
  const savedTheme = readStorage("kerpeten-studio-theme");

  return {
    view: "projects",
    defaultsTab: "config",
    theme: savedTheme === "light" ? "light" : "dark",
    system: null,
    settings: null,
    roots: [],
    projects: [],
    activeProjectId: readStorage("kerpeten-studio-project"),
    mergeRequests: [],
    mrFetchedAt: null,
    mrStale: false,
    mrProblem: null,
    mrLoading: false,
    runs: [],
    activeRunId: null,
    activeRunDetail: null,
    activeRunLogs: [],
    discussions: [],
    discussionsKey: null,
    discussionsFetchedAt: null,
    discussionsStale: false,
    discussionsLoading: false,
    discussionsProblem: null,
    activeMr: null,
    mrTab: "changes",
    mrChanges: null,
    mrChangesStale: false,
    mrChangesLoading: false,
    mrChangesProblem: null,
    mrSizeProblem: null,
    defaults: null,
    secrets: [],
    toast: "",
  };
}

type Listener = (state: AppState) => void;

export class Store {
  private state: AppState = makeInitialState();

  private readonly listeners = new Set<Listener>();

  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  public get(): AppState {
    return this.state;
  }

  public update(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };

    if (patch.theme !== undefined) {
      if (typeof document !== "undefined") document.documentElement.dataset.theme = patch.theme;

      if (typeof localStorage !== "undefined") localStorage.setItem("kerpeten-studio-theme", patch.theme);
    }

    if (patch.activeProjectId !== undefined && typeof localStorage !== "undefined") {
      if (patch.activeProjectId === null) localStorage.removeItem("kerpeten-studio-project");
      else localStorage.setItem("kerpeten-studio-project", patch.activeProjectId);
    }

    for (const listener of this.listeners) listener(this.state);
  }

  public notify(message: string): void {
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);

    this.update({ toast: message });
    this.toastTimer = setTimeout(() => {
      this.toastTimer = null;
      this.update({ toast: "" });
    }, 3200);
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }
}
