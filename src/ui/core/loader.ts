import type {
  CachedDiscussions,
  DefaultsBundle,
  DiscussionThread,
  LogLine,
  MergeRequestChanges,
  MergeRequestList,
  ProjectSummary,
  ReviewRunDetail,
  ReviewRunSummary,
  RootRecord,
  SecretInfo,
  StudioSettings,
  SystemStatus,
} from "../../shared/types/api.ts";
import type { DefaultsTab, MrTab, RouteView, Store } from "./store.ts";

export interface StudioLoaderApi {
  getSystem(refresh?: boolean): Promise<SystemStatus>;
  getSettings(): Promise<StudioSettings>;
  listRoots(): Promise<RootRecord[]>;
  listProjects(includeHidden?: boolean): Promise<ProjectSummary[]>;
  getCachedMergeRequests(projectId: string, signal?: AbortSignal): Promise<MergeRequestList>;
  listMergeRequests(projectId: string, refresh?: boolean, signal?: AbortSignal): Promise<MergeRequestList>;
  getCachedMergeRequestChanges(
    projectId: string,
    mrNumber: number,
    signal?: AbortSignal,
  ): Promise<MergeRequestChanges | undefined>;
  getMergeRequestChanges(
    projectId: string,
    mrNumber: number,
    refresh?: boolean,
    signal?: AbortSignal,
  ): Promise<MergeRequestChanges>;
  getCachedDiscussions(projectId: string, mrNumber: number, signal?: AbortSignal): Promise<CachedDiscussions>;
  getDiscussions(
    projectId: string,
    mrNumber: number,
    refresh?: boolean,
    signal?: AbortSignal,
  ): Promise<DiscussionThread[]>;
  listRuns(projectId?: string, signal?: AbortSignal): Promise<ReviewRunSummary[]>;
  getRun(runId: string, signal?: AbortSignal): Promise<ReviewRunDetail>;
  getRunLogs(runId: string, after?: number, signal?: AbortSignal): Promise<LogLine[]>;
  getDefaults(): Promise<DefaultsBundle>;
  listSecrets(): Promise<SecretInfo[]>;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function resetController(current: AbortController | null): AbortController {
  current?.abort();

  return new AbortController();
}

export class StudioLoader {
  private readonly api: StudioLoaderApi;

  private readonly store: Store;

  private readonly onScrollTop: () => void;

  private listSequence = 0;

  private runsSequence = 0;

  private runDetailSequence = 0;

  private changesSequence = 0;

  private discussionSequence = 0;

  private listAbort: AbortController | null = null;

  private runsAbort: AbortController | null = null;

  private runDetailAbort: AbortController | null = null;

  private changesAbort: AbortController | null = null;

  private discussionsAbort: AbortController | null = null;

  public constructor(api: StudioLoaderApi, store: Store, onScrollTop: () => void = () => {}) {
    this.api = api;
    this.store = store;
    this.onScrollTop = onScrollTop;
  }

  public navigate(view: RouteView, options?: { readonly runId?: string; readonly defaultsTab?: DefaultsTab }): void {
    this.store.update({
      view,
      ...(options?.runId !== undefined ? { activeRunId: options.runId } : {}),
      ...(options?.defaultsTab !== undefined ? { defaultsTab: options.defaultsTab } : {}),
    });

    if (view === "defaults") void this.refreshDefaults();

    if (view === "runs") void this.refreshRuns();

    if (view === "mrs" && this.store.get().activeProjectId !== null) void this.refreshMergeRequests(false);
  }

  public async bootstrapData(): Promise<void> {
    void this.refreshSystem(false).catch(() => {});
    void this.refreshDefaults().catch(() => {});
    await this.refreshProjects();

    if (this.store.get().activeProjectId !== null) {
      await Promise.all([this.refreshRuns(), this.refreshMergeRequests(false)]);
    }
  }

  public async selectProject(projectId: string, openMrs = false): Promise<void> {
    this.listAbort?.abort();
    this.runsAbort?.abort();
    this.changesAbort?.abort();
    this.discussionsAbort?.abort();
    this.changesSequence += 1;
    this.discussionSequence += 1;

    const currentView = this.store.get().view;
    const nextView: RouteView = openMrs ? "mrs" : currentView === "mr" ? "mrs" : currentView;

    this.store.update({
      view: nextView,
      activeProjectId: projectId,
      mergeRequests: [],
      mrFetchedAt: null,
      mrStale: false,
      mrProblem: null,
      mrSizeProblem: null,
      runs: [],
      activeMr: null,
      mrChanges: null,
      mrChangesStale: false,
      mrChangesLoading: false,
      mrChangesProblem: null,
      discussions: [],
      discussionsKey: null,
      discussionsFetchedAt: null,
      discussionsStale: false,
      discussionsLoading: false,
      discussionsProblem: null,
    });

    await Promise.all([this.refreshMergeRequests(false), this.refreshRuns()]);
  }

  public async refreshProjects(): Promise<void> {
    const [roots, projects] = await Promise.all([this.api.listRoots(), this.api.listProjects()]);
    const currentId = this.store.get().activeProjectId;
    const stillExists = currentId !== null && projects.some((p) => p.id === currentId);
    const activeProjectId = stillExists ? currentId : (projects[0]?.id ?? null);

    this.store.update({ roots, projects, activeProjectId });
  }

  public async refreshMergeRequests(force = false): Promise<void> {
    const projectId = this.store.get().activeProjectId;

    if (projectId === null) return;

    const sequence = ++this.listSequence;

    this.listAbort = resetController(this.listAbort);
    const { signal } = this.listAbort;
    const superseded = (): boolean => {
      if (sequence !== this.listSequence) return true;

      if (this.store.get().activeProjectId === projectId) return false;

      this.store.update({ mrLoading: false });

      return true;
    };

    this.store.update({ mrLoading: true, mrProblem: null });

    try {
      if (!force) {
        const cached = await this.api.getCachedMergeRequests(projectId, signal);

        if (superseded()) return;

        if (cached.fetchedAt !== null && !cached.stale) {
          this.store.update({
            mergeRequests: cached.items,
            mrFetchedAt: cached.fetchedAt,
            mrStale: false,
            mrProblem: null,
            mrSizeProblem: cached.sizeProblem,
            mrLoading: false,
          });

          return;
        }

        if (cached.fetchedAt !== null) {
          this.store.update({
            mergeRequests: cached.items,
            mrFetchedAt: cached.fetchedAt,
            mrStale: true,
            mrProblem: null,
            mrSizeProblem: cached.sizeProblem,
            mrLoading: true,
          });
        }
      }

      const res = await this.api.listMergeRequests(projectId, force, signal);

      if (superseded()) return;

      this.store.update({
        mergeRequests: res.items,
        mrFetchedAt: res.fetchedAt,
        mrStale: res.stale,
        mrProblem: res.problem,
        mrSizeProblem: res.sizeProblem,
        mrLoading: false,
      });
    } catch (error) {
      if (isAbortError(error) || superseded()) return;

      this.store.update({
        mrLoading: false,
        mrStale: true,
        mrProblem: error instanceof Error ? error.message : String(error),
      });
    }
  }

  public async openMergeRequest(projectId: string, number: number, tab: MrTab = "changes"): Promise<void> {
    const state = this.store.get();
    const switchedProject = projectId !== state.activeProjectId;
    const current = state.activeMr;
    const same = current !== null && current.projectId === projectId && current.number === number;
    const key = `${projectId}:${number}`;

    if (switchedProject) {
      this.listAbort?.abort();
      this.runsAbort?.abort();
    }

    if (!same) {
      this.changesAbort?.abort();
      this.discussionsAbort?.abort();
    }

    this.store.update({
      view: "mr",
      activeProjectId: projectId,
      activeMr: { projectId, number },
      mrTab: tab,
      ...(switchedProject
        ? {
            mergeRequests: [],
            mrFetchedAt: null,
            mrStale: false,
            mrProblem: null,
            mrSizeProblem: null,
            runs: [],
          }
        : {}),
      ...(same
        ? {}
        : {
            mrChanges: null,
            mrChangesStale: false,
            mrChangesLoading: false,
            mrChangesProblem: null,
            ...(state.discussionsKey === key
              ? {}
              : {
                  discussions: [],
                  discussionsKey: key,
                  discussionsFetchedAt: null,
                  discussionsStale: false,
                  discussionsLoading: false,
                  discussionsProblem: null,
                }),
          }),
    });
    this.onScrollTop();

    if (switchedProject) {
      void this.refreshRuns();
      void this.refreshMergeRequests(false);
    }

    if (tab === "discussion") {
      void this.hydrateCachedChanges(projectId, number);
      await this.refreshDiscussions(projectId, number, false);

      const latest = this.store.get();

      if (
        this.sameActiveMr(projectId, number) &&
        !latest.mrChangesLoading &&
        (latest.mrChanges === null || latest.mrChangesStale)
      ) {
        void this.refreshChanges(false);
      }

      return;
    }

    if (tab === "reviews" || tab === "commits") {
      void this.hydrateCachedChanges(projectId, number);
      await this.hydrateCachedDiscussions(projectId, number);

      const latest = this.store.get();
      const discReady =
        latest.discussionsKey === key && latest.discussionsFetchedAt !== null && !latest.discussionsStale;

      if (this.sameActiveMr(projectId, number) && !discReady && !latest.discussionsLoading) {
        void this.refreshDiscussions(projectId, number, false);
      }

      if (
        this.sameActiveMr(projectId, number) &&
        !latest.mrChangesLoading &&
        (latest.mrChanges === null || latest.mrChangesStale)
      ) {
        void this.refreshChanges(false);
      }

      return;
    }

    const discFreshPromise = this.hydrateCachedDiscussions(projectId, number);

    await this.refreshChanges(false);
    await discFreshPromise;

    const latest = this.store.get();
    const discReady =
      latest.discussionsKey === key && latest.discussionsFetchedAt !== null && !latest.discussionsStale;

    if (this.sameActiveMr(projectId, number) && !discReady && !latest.discussionsLoading) {
      void this.refreshDiscussions(projectId, number, false);
    }
  }

  public selectMrTab(tab: MrTab): void {
    const state = this.store.get();

    this.store.update({ mrTab: tab });
    const active = state.activeMr;

    if (active === null) return;

    const key = `${active.projectId}:${active.number}`;

    if (tab === "discussion" || tab === "commits") {
      const hasFresh =
        state.discussionsKey === key && state.discussionsFetchedAt !== null && !state.discussionsStale;

      if (!hasFresh && !state.discussionsLoading) {
        void this.refreshDiscussions(active.projectId, active.number, false);
      }
    } else if (tab === "changes") {
      const hasVerified = state.mrChanges !== null && !state.mrChangesStale;

      if (!hasVerified && !state.mrChangesLoading) {
        void this.refreshChanges(false);
      }
    }
  }

  public async refreshChanges(force = false): Promise<void> {
    const target = this.store.get().activeMr;

    if (target === null) return;

    const sequence = ++this.changesSequence;

    this.changesAbort = resetController(this.changesAbort);
    const { signal } = this.changesAbort;
    const superseded = (): boolean => {
      if (sequence !== this.changesSequence) return true;

      if (this.sameActiveMr(target.projectId, target.number)) return false;

      this.store.update({ mrChangesLoading: false });

      return true;
    };

    this.store.update({ mrChangesLoading: true, mrChangesProblem: null });

    try {
      if (!force) {
        const cached = await this.api.getCachedMergeRequestChanges(target.projectId, target.number, signal);

        if (superseded()) return;

        if (cached !== undefined) {
          this.store.update({
            mrChanges: cached,
            mrChangesStale: true,
            mrChangesLoading: true,
            mrChangesProblem: null,
          });
        }
      }

      const changes = await this.api.getMergeRequestChanges(target.projectId, target.number, force, signal);

      if (superseded()) return;

      this.store.update({
        mrChanges: changes,
        mrChangesStale: false,
        mrChangesLoading: false,
        mrChangesProblem: null,
        mergeRequests: this.store
          .get()
          .mergeRequests.map((mr) =>
            mr.projectId === changes.mr.projectId && mr.number === changes.mr.number ? changes.mr : mr,
          ),
      });
    } catch (error) {
      if (isAbortError(error) || superseded()) return;

      this.store.update({
        mrChangesLoading: false,
        mrChangesStale: this.store.get().mrChanges !== null,
        mrChangesProblem: error instanceof Error ? error.message : String(error),
      });
    }
  }

  public async refreshRuns(): Promise<void> {
    const projectId = this.store.get().activeProjectId ?? undefined;
    const sequence = ++this.runsSequence;

    this.runsAbort = resetController(this.runsAbort);
    const { signal } = this.runsAbort;

    try {
      const runs = await this.api.listRuns(projectId, signal);

      if (sequence !== this.runsSequence || (this.store.get().activeProjectId ?? undefined) !== projectId) return;

      this.store.update({ runs });
    } catch (error) {
      if (isAbortError(error)) return;

      throw error;
    }
  }

  public async openRun(runId: string): Promise<void> {
    const sequence = ++this.runDetailSequence;

    this.runDetailAbort = resetController(this.runDetailAbort);
    const { signal } = this.runDetailAbort;

    this.store.update({ view: "result", activeRunId: runId });

    try {
      const [detail, logs] = await Promise.all([this.api.getRun(runId, signal), this.api.getRunLogs(runId, 0, signal)]);

      if (sequence !== this.runDetailSequence || this.store.get().activeRunId !== runId) return;

      this.store.update({ activeRunDetail: detail, activeRunLogs: logs });
      void this.refreshDiscussions(detail.projectId, detail.mrNumber, false);
    } catch (error) {
      if (isAbortError(error)) return;

      throw error;
    }
  }

  public async refreshDiscussions(projectId: string, mrNumber: number, force = false): Promise<void> {
    const key = `${projectId}:${mrNumber}`;
    const sequence = ++this.discussionSequence;

    this.discussionsAbort = resetController(this.discussionsAbort);
    const { signal } = this.discussionsAbort;

    this.store.update({
      discussionsKey: key,
      discussionsLoading: true,
      discussionsProblem: null,
      ...(this.store.get().discussionsKey === key
        ? {}
        : { discussions: [], discussionsFetchedAt: null, discussionsStale: false }),
    });

    try {
      if (!force) {
        const cached = await this.api.getCachedDiscussions(projectId, mrNumber, signal);

        if (sequence !== this.discussionSequence) return;

        if (cached.fetchedAt !== null && !cached.stale) {
          this.store.update({
            discussionsKey: key,
            discussions: cached.threads,
            discussionsFetchedAt: cached.fetchedAt,
            discussionsStale: false,
            discussionsLoading: false,
            discussionsProblem: null,
          });

          return;
        }

        if (cached.fetchedAt !== null) {
          this.store.update({
            discussionsKey: key,
            discussions: cached.threads,
            discussionsFetchedAt: cached.fetchedAt,
            discussionsStale: true,
            discussionsLoading: true,
            discussionsProblem: null,
          });
        }
      }

      const threads = await this.api.getDiscussions(projectId, mrNumber, force, signal);

      if (sequence !== this.discussionSequence) return;

      this.store.update({
        discussionsKey: key,
        discussions: threads,
        discussionsFetchedAt: new Date().toISOString(),
        discussionsStale: false,
        discussionsLoading: false,
        discussionsProblem: null,
      });
    } catch (error) {
      if (isAbortError(error) || sequence !== this.discussionSequence) return;

      this.store.update({
        discussionsLoading: false,
        discussionsStale: this.store.get().discussionsFetchedAt !== null,
        discussionsProblem: error instanceof Error ? error.message : String(error),
      });
    }
  }

  public async refreshDefaults(): Promise<void> {
    const [defaults, secrets] = await Promise.all([this.api.getDefaults(), this.api.listSecrets()]);

    this.store.update({ defaults, secrets });
  }

  public async refreshSystem(force = false): Promise<void> {
    const [system, settings] = await Promise.all([this.api.getSystem(force), this.api.getSettings()]);

    this.store.update({ system, settings });
  }

  private sameActiveMr(projectId: string, number: number): boolean {
    const current = this.store.get().activeMr;

    return current !== null && current.projectId === projectId && current.number === number;
  }

  private async hydrateCachedDiscussions(projectId: string, mrNumber: number): Promise<boolean> {
    const key = `${projectId}:${mrNumber}`;
    const sequence = ++this.discussionSequence;

    this.discussionsAbort = resetController(this.discussionsAbort);
    const { signal } = this.discussionsAbort;

    try {
      const cached = await this.api.getCachedDiscussions(projectId, mrNumber, signal);

      if (sequence !== this.discussionSequence || !this.sameActiveMr(projectId, mrNumber)) return false;

      if (cached.fetchedAt !== null) {
        this.store.update({
          discussionsKey: key,
          discussions: cached.threads,
          discussionsFetchedAt: cached.fetchedAt,
          discussionsStale: cached.stale,
          discussionsLoading: false,
          discussionsProblem: null,
        });

        return !cached.stale;
      }

      return false;
    } catch {
      return false;
    }
  }

  private async hydrateCachedChanges(projectId: string, mrNumber: number): Promise<boolean> {
    const sequence = ++this.changesSequence;

    this.changesAbort = resetController(this.changesAbort);
    const { signal } = this.changesAbort;

    try {
      const cached = await this.api.getCachedMergeRequestChanges(projectId, mrNumber, signal);

      if (sequence !== this.changesSequence || !this.sameActiveMr(projectId, mrNumber)) return false;

      if (cached !== undefined) {
        this.store.update({
          mrChanges: cached,
          mrChangesStale: true,
          mrChangesLoading: false,
          mrChangesProblem: null,
        });

        return true;
      }

      return false;
    } catch {
      return false;
    }
  }
}
