import type { MergeRequestRecord, ProjectSummary, StudioEvent } from "../shared/types/api.ts";
import { StudioApi } from "./core/api.ts";
import { h, replaceContent } from "./core/dom.ts";
import { EventClient } from "./core/events.ts";
import { StudioLoader } from "./core/loader.ts";
import { type DefaultsTab, type MrTab, type RouteView, Store } from "./core/store.ts";
import { renderDefaultsView } from "./views/DefaultsView.ts";
import {
  closeLineComposer,
  focusGeneralComment,
  moveFileFocus,
  renderMergeRequestView,
} from "./views/MergeRequestView.ts";
import { renderMergeRequestsView } from "./views/MergeRequestsView.ts";
import { renderProjectsView } from "./views/ProjectsView.ts";
import { moveFindingFocus, renderResultView } from "./views/ResultView.ts";
import { renderRunsView } from "./views/RunsView.ts";
import { renderRail, renderTopBar } from "./views/ShellView.ts";
import type { UiController } from "./views/types.ts";

const api = new StudioApi();
const store = new Store();
const events = new EventClient();
const loader = new StudioLoader(api, store, () => window.scrollTo(0, 0));

const railEl = document.getElementById("rail") as HTMLElement;
const mainEl = document.getElementById("main") as HTMLElement;
const modalEl = document.getElementById("modal") as HTMLDialogElement;
const toastEl = document.getElementById("toast") as HTMLElement;

document.documentElement.dataset.theme = store.get().theme;

const ctrl: UiController = {
  api,
  store,

  navigate(view: RouteView, options?: { readonly runId?: string; readonly defaultsTab?: DefaultsTab }): void {
    loader.navigate(view, options);
  },

  selectProject(projectId: string, openMrs = false): Promise<void> {
    return loader.selectProject(projectId, openMrs);
  },

  refreshProjects(): Promise<void> {
    return loader.refreshProjects();
  },

  refreshMergeRequests(force = false): Promise<void> {
    return loader.refreshMergeRequests(force);
  },

  openMergeRequest(projectId: string, number: number, tab: MrTab = "changes"): Promise<void> {
    return loader.openMergeRequest(projectId, number, tab);
  },

  selectMrTab(tab: MrTab): void {
    loader.selectMrTab(tab);
  },

  refreshChanges(force = false): Promise<void> {
    return loader.refreshChanges(force);
  },

  refreshRuns(): Promise<void> {
    return loader.refreshRuns();
  },

  openRun(runId: string): Promise<void> {
    return loader.openRun(runId);
  },

  refreshDiscussions(projectId: string, mrNumber: number, force = false): Promise<void> {
    return loader.refreshDiscussions(projectId, mrNumber, force);
  },

  refreshDefaults(): Promise<void> {
    return loader.refreshDefaults();
  },

  refreshSystem(force = false): Promise<void> {
    return loader.refreshSystem(force);
  },

  toggleTheme(): void {
    const next = store.get().theme === "dark" ? "light" : "dark";

    store.update({ theme: next });
    void api.patchSettings({ theme: next }).catch(() => {});
  },

  openModal(content: Node): void {
    modalEl.replaceChildren(content);

    if (!modalEl.open) modalEl.showModal();
  },

  closeModal(): void {
    if (modalEl.open) modalEl.close();
  },

  openRunSetupDialog(project: ProjectSummary, mr: MergeRequestRecord): void {
    void showRunSetupModal(project, mr);
  },

  openHelpDialog(): void {
    ctrl.openModal(
      h(
        "div",
        { className: "stack" },
        h(
          "div",
          { className: "split" },
          h("h2", null, "Keyboard shortcuts"),
          h("button", { className: "quiet compact", type: "button", on: { click: () => ctrl.closeModal() } }, "Close"),
        ),
        h(
          "table",
          null,
          h("tr", null, h("td", null, h("kbd", null, "1–4")), h("td", null, "Projects, Active MRs, Review runs, Studio defaults")),
          h("tr", null, h("td", null, h("kbd", null, "/")), h("td", null, "Focus search on Projects, Active MRs or changed files")),
          h("tr", null, h("td", null, h("kbd", null, "[ / ]")), h("td", null, "Previous / next change in the file")),
          h("tr", null, h("td", null, h("kbd", null, "F / V")), h("td", null, "Toggle focus / mark file viewed")),
          h("tr", null, h("td", null, h("kbd", null, "J / K")), h("td", null, "Next / previous finding in Result view, or file in MR view")),
          h("tr", null, h("td", null, h("kbd", null, "C")), h("td", null, "Focus general MR comment box")),
          h("tr", null, h("td", null, h("kbd", null, "T")), h("td", null, "Toggle dark / light theme")),
          h("tr", null, h("td", null, h("kbd", null, "Ctrl+Enter")), h("td", null, "Post from focused comment editor")),
          h("tr", null, h("td", null, h("kbd", null, "Esc")), h("td", null, "Close active dialog or line comment editor")),
        ),
      ),
    );
  },
};

async function showRunSetupModal(project: ProjectSummary, mr: MergeRequestRecord): Promise<void> {
  const effective = await api.getEffectiveSetup(project.id);
  const attr = effective.attribution;

  let fullReview = true;
  let extraContext = "";
  let reviewerProvider = attr?.reviewer.provider ?? "chatgpt";
  let reviewerModel = attr?.reviewer.model ?? "gpt-6.3-astra";
  let reviewerEffort = attr?.reviewer.effort ?? "";
  let reviewerProfile: "normal" | "heavy" = (attr?.reviewer.profile as "normal" | "heavy") ?? "normal";
  let judgeProvider = attr?.judge.provider ?? "chatgpt";
  let judgeModel = attr?.judge.model ?? "gpt-6-luna";
  let judgeEffort = attr?.judge.effort ?? "max";
  let errorText = "";
  let starting = false;

  const container = h("div", { className: "stack" });

  const render = (): void => {
    replaceContent(
      container,
      h(
        "div",
        { className: "split" },
        h("h2", null, `Run Kerpeten dry run · #${mr.number}`),
        h("button", { className: "quiet compact", type: "button", on: { click: () => ctrl.closeModal() } }, "Close"),
      ),
      h("p", { className: "muted" }, `${mr.title} (${mr.sourceBranch} → ${mr.targetBranch})`),
      h(
        "div",
        { className: "notice" },
        "Safe dry run: Kerpeten runs in an isolated repository copy without touching your working tree or posting automatically. You choose which comments to send afterwards.",
      ),
      effective.problems.length > 0 ? h("div", { className: "notice bad-box" }, effective.problems.join(" · ")) : null,
      effective.untrustedEndpoints.length > 0
        ? h(
            "div",
            { className: "notice warn-box stack tight" },
            h("strong", null, "Approve project endpoints before running:"),
            effective.untrustedEndpoints.map((ep) =>
              h(
                "div",
                { className: "split wrap" },
                h("code", null, `${ep.variable}=${ep.url}`),
                h(
                  "button",
                  {
                    className: "compact",
                    type: "button",
                    on: {
                      click: async () => {
                        await api.trustEndpoint(project.id, ep.variable, ep.url);
                        void showRunSetupModal(project, mr);
                      },
                    },
                  },
                  "Trust for this project",
                ),
              ),
            ),
          )
        : null,
      h(
        "div",
        { className: "segment" },
        h(
          "label",
          null,
          h("input", {
            type: "radio",
            name: "scope",
            checked: fullReview,
            on: {
              change: () => {
                fullReview = true;
              },
            },
          }),
          "Full MR (--full)",
        ),
        h(
          "label",
          null,
          h("input", {
            type: "radio",
            name: "scope",
            checked: !fullReview,
            on: {
              change: () => {
                fullReview = false;
              },
            },
          }),
          "Incremental (new commits)",
        ),
      ),
      h(
        "div",
        { className: "fields" },
        h(
          "label",
          { className: "field" },
          "Reviewer provider",
          h(
            "select",
            {
              on: {
                change: (event) => {
                  reviewerProvider = (event.target as HTMLSelectElement).value;
                },
              },
            },
            ["chatgpt", "openrouter", "openai", "anthropic"].map((p) =>
              h("option", { value: p, selected: reviewerProvider === p }, p),
            ),
          ),
        ),
        h(
          "label",
          { className: "field" },
          "Reviewer model",
          h("input", {
            value: reviewerModel,
            on: {
              input: (event) => {
                reviewerModel = (event.target as HTMLInputElement).value;
              },
            },
          }),
        ),
        h(
          "label",
          { className: "field" },
          "Reviewer effort",
          h(
            "select",
            {
              on: {
                change: (event) => {
                  reviewerEffort = (event.target as HTMLSelectElement).value;
                },
              },
            },
            ["", "low", "medium", "high", "xhigh", "max"].map((e) =>
              h("option", { value: e, selected: reviewerEffort === e }, e || "provider default"),
            ),
          ),
        ),
        h(
          "label",
          { className: "field" },
          "Reviewer profile",
          h(
            "select",
            {
              on: {
                change: (event) => {
                  reviewerProfile = (event.target as HTMLSelectElement).value as "normal" | "heavy";
                },
              },
            },
            h("option", { value: "normal", selected: reviewerProfile === "normal" }, "normal"),
            h("option", { value: "heavy", selected: reviewerProfile === "heavy" }, "heavy"),
          ),
        ),
      ),
      h(
        "div",
        { className: "fields" },
        h(
          "label",
          { className: "field" },
          "Judge provider",
          h(
            "select",
            {
              on: {
                change: (event) => {
                  judgeProvider = (event.target as HTMLSelectElement).value;
                },
              },
            },
            ["chatgpt", "openrouter", "openai", "anthropic"].map((p) =>
              h("option", { value: p, selected: judgeProvider === p }, p),
            ),
          ),
        ),
        h(
          "label",
          { className: "field" },
          "Judge model",
          h("input", {
            value: judgeModel,
            on: {
              input: (event) => {
                judgeModel = (event.target as HTMLInputElement).value;
              },
            },
          }),
        ),
        h(
          "label",
          { className: "field" },
          "Judge effort",
          h(
            "select",
            {
              on: {
                change: (event) => {
                  judgeEffort = (event.target as HTMLSelectElement).value;
                },
              },
            },
            ["", "low", "medium", "high", "xhigh", "max"].map((e) =>
              h("option", { value: e, selected: judgeEffort === e }, e || "provider default"),
            ),
          ),
        ),
      ),
      h(
        "label",
        { className: "field" },
        "Extra context for this run (optional)",
        h("textarea", {
          rows: 3,
          value: extraContext,
          placeholder: "Optional focus notes passed via --extra-context...",
          on: {
            input: (event) => {
              extraContext = (event.target as HTMLTextAreaElement).value;
            },
          },
        }),
      ),
      errorText ? h("div", { className: "notice bad-box" }, errorText) : null,
      h(
        "div",
        { className: "row split" },
        h("button", { type: "button", on: { click: () => ctrl.closeModal() } }, "Cancel"),
        h(
          "button",
          {
            className: "primary",
            type: "button",
            disabled: starting || effective.untrustedEndpoints.length > 0,
            on: {
              click: async () => {
                starting = true;
                errorText = "";
                render();

                try {
                  const run = await api.startRun(project.id, mr.number, {
                    full: fullReview,
                    extraContext: extraContext.trim() || undefined,
                    overrides: {
                      reviewerProvider,
                      reviewerModel: reviewerModel.trim(),
                      reviewerEffort: reviewerEffort || null,
                      reviewerProfile,
                      judgeProvider,
                      judgeModel: judgeModel.trim(),
                      judgeEffort: judgeEffort || null,
                    },
                  });

                  ctrl.closeModal();
                  await ctrl.refreshRuns();
                  await ctrl.openRun(run.id);
                } catch (error) {
                  starting = false;
                  errorText = error instanceof Error ? error.message : String(error);
                  render();
                }
              },
            },
          },
          starting ? "Starting..." : "Start dry run",
        ),
      ),
    );
  };

  render();
  ctrl.openModal(container);
}

function handleEvent(event: StudioEvent): void {
  const state = store.get();

  if (event.type === "run.log" && state.activeRunId === event.runId) {
    store.update({ activeRunLogs: [...state.activeRunLogs, ...event.lines] });
  } else if (event.type === "run.state") {
    void ctrl.refreshRuns();

    if (state.activeRunId === event.runId) {
      if (event.state === "succeeded" || event.state === "partial" || event.state === "failed" || event.state === "cancelled") {
        if (state.view === "result") void ctrl.openRun(event.runId);
      } else if (state.activeRunDetail !== null) {
        store.update({
          activeRunDetail: { ...state.activeRunDetail, state: event.state, phase: event.phase },
        });
      }
    }
  } else if (event.type === "scan.progress" && event.done) {
    void ctrl.refreshProjects();
  } else if (event.type === "resync") {
    void bootstrapData();
  }
}

function renderApp(): void {
  const active = document.activeElement as HTMLElement | null;
  const activeId = active?.id ?? "";
  const isTextInput = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
  const selectionStart = isTextInput ? active.selectionStart : null;
  const selectionEnd = isTextInput ? active.selectionEnd : null;

  const state = store.get();

  renderRail(railEl, state, ctrl);
  toastEl.textContent = state.toast;

  let bodyView: HTMLElement;

  if (state.view === "projects") bodyView = renderProjectsView(state, ctrl);
  else if (state.view === "mrs") bodyView = renderMergeRequestsView(state, ctrl);
  else if (state.view === "mr") bodyView = renderMergeRequestView(state, ctrl);
  else if (state.view === "runs") bodyView = renderRunsView(state, ctrl);
  else if (state.view === "result") bodyView = renderResultView(state, ctrl);
  else bodyView = renderDefaultsView(state, ctrl);

  const topBar = renderTopBar(state, ctrl);

  if (mainEl.lastElementChild === bodyView && mainEl.firstElementChild !== null) {
    mainEl.firstElementChild.replaceWith(topBar);
  } else {
    replaceContent(mainEl, topBar, bodyView);
  }

  if (activeId !== "") {
    const next = document.getElementById(activeId) as HTMLElement | null;

    if (next !== null) {
      next.focus({ preventScroll: true });

      if (
        (next instanceof HTMLInputElement || next instanceof HTMLTextAreaElement) &&
        selectionStart !== null &&
        selectionEnd !== null
      ) {
        try {
          next.setSelectionRange(selectionStart, selectionEnd);
        } catch {
          return;
        }
      }
    }
  }
}

store.subscribe(renderApp);

window.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement | null;
  const inInput =
    target !== null &&
    (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);

  if (event.key === "Escape" && modalEl.open) {
    modalEl.close();

    return;
  }

  if (event.key === "Escape" && store.get().view === "mr") {
    closeLineComposer();

    return;
  }

  const fileCheckbox = target?.matches(".filetools input[type=checkbox], .viewed-toggle input");

  if ((inInput && !fileCheckbox) || modalEl.open || event.metaKey || event.ctrlKey || event.altKey) return;

  if (store.get().view === "mr" && store.get().mrTab === "changes") {
    const actions: Record<string, string> = {
      "[": ".change-step button:first-child",
      "]": ".change-step button:last-child",
      f: "#diff-focus",
      v: ".viewed-toggle input",
    };
    const selector = actions[event.key.toLowerCase()];

    if (selector) {
      event.preventDefault();
      document.querySelector<HTMLElement>(selector)?.click();
      return;
    }
  }

  if (event.key === "1") ctrl.navigate("projects");
  else if (event.key === "2") ctrl.navigate("mrs");
  else if (event.key === "3") ctrl.navigate("runs");
  else if (event.key === "4") ctrl.navigate("defaults");
  else if (event.key === "t" || event.key === "T") ctrl.toggleTheme();
  else if (event.key === "?") ctrl.openHelpDialog();
  else if (event.key === "/") {
    event.preventDefault();
    if (document.querySelector(".focus-mode #changes-search")) document.getElementById("diff-focus")?.click();
    const input = (document.getElementById("projects-search") ??
      document.getElementById("mrs-search") ??
      document.getElementById("changes-search")) as HTMLInputElement | null;

    input?.focus();
  } else if ((event.key === "c" || event.key === "C") && store.get().view === "mr") {
    event.preventDefault();
    focusGeneralComment();
  } else if (event.key === "c" || event.key === "C") {
    const box = document.getElementById("general-comment-box") as HTMLTextAreaElement | null;

    if (box) {
      event.preventDefault();
      box.focus();
    }
  } else if (event.key === "j" || event.key === "J") {
    if (store.get().view === "result") moveFindingFocus(1, store.get(), ctrl);
    else if (store.get().view === "mr" && store.get().mrTab === "changes") moveFileFocus(1);
  } else if (event.key === "k" || event.key === "K") {
    if (store.get().view === "result") moveFindingFocus(-1, store.get(), ctrl);
    else if (store.get().view === "mr" && store.get().mrTab === "changes") moveFileFocus(-1);
  }
});

async function bootstrapData(): Promise<void> {
  await loader.bootstrapData();
}

async function boot(): Promise<void> {
  const ok = await api.initSession();

  if (!ok) {
    replaceContent(
      mainEl,
      h(
        "div",
        { className: "page" },
        h(
          "div",
          { className: "surface empty" },
          h("h2", null, "Session expired"),
          h("p", { className: "muted" }, "Launch Kerpeten Studio again from your terminal to establish a fresh local session."),
        ),
      ),
    );

    return;
  }

  events.start(() => api.getSessionToken(), handleEvent);
  renderApp();
  await bootstrapData();
}

void boot();
