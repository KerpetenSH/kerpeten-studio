import type { MergeRequestRecord, ProjectSummary } from "../../shared/types/api.ts";
import type { StudioApi } from "../core/api.ts";
import type { AppState, DefaultsTab, MrTab, RouteView, Store } from "../core/store.ts";

export interface UiController {
  readonly api: StudioApi;
  readonly store: Store;
  navigate(view: RouteView, options?: { readonly runId?: string; readonly defaultsTab?: DefaultsTab }): void;
  selectProject(projectId: string, openMrs?: boolean): Promise<void>;
  refreshProjects(): Promise<void>;
  refreshMergeRequests(force?: boolean): Promise<void>;
  refreshRuns(): Promise<void>;
  openRun(runId: string): Promise<void>;
  refreshDiscussions(projectId: string, mrNumber: number, force?: boolean): Promise<void>;
  refreshDefaults(): Promise<void>;
  refreshSystem(force?: boolean): Promise<void>;
  toggleTheme(): void;
  openModal(content: Node): void;
  closeModal(): void;
  openRunSetupDialog(project: ProjectSummary, mr: MergeRequestRecord): void;
  openMergeRequest(projectId: string, number: number, tab?: MrTab): Promise<void>;
  selectMrTab(tab: MrTab): void;
  refreshChanges(force?: boolean): Promise<void>;
  openHelpDialog(): void;
}

export type RenderViewFn = (state: AppState, ctrl: UiController) => HTMLElement;
