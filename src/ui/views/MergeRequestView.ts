import type {
  DiscussionThread,
  MergeRequestChanges,
  MergeRequestRecord,
  ProjectSummary,
  ReviewRunSummary,
} from "../../shared/types/api.ts";
import { ApiFailure } from "../core/api.ts";
import { h, relativeTime, renderMarkdown, replaceContent } from "../core/dom.ts";
import type { AppState, MrTab } from "../core/store.ts";
import { CommitPane, discussionBody } from "./CommitPane.ts";
import { DiffPane } from "./DiffPane.ts";
import { visibleText } from "./diffText.ts";
import { formatCount, renderSizeCell } from "./MergeRequestSizeCell.ts";
import type { UiController } from "./types.ts";

interface GeneralDraft {
  body: string;
  preview: boolean;
  posting: boolean;
  requestId: string;
}

const RUN_LIMIT = 100;

const generalDrafts = new Map<string, GeneralDraft>();

let currentPage: MergeRequestPage | null = null;

function generalDraftFor(key: string): GeneralDraft {
  const existing = generalDrafts.get(key);

  if (existing !== undefined) return existing;

  const draft: GeneralDraft = { body: "", preview: false, posting: false, requestId: crypto.randomUUID() };

  generalDrafts.set(key, draft);

  return draft;
}

class MergeRequestPage {
  public readonly key: string;

  public readonly element: HTMLElement;

  private readonly ctrl: UiController;

  private readonly projectId: string;

  private readonly number: number;

  private readonly draft: GeneralDraft;

  private readonly diff: DiffPane;

  private readonly commits: CommitPane;

  private readonly header = h("div", null);

  private readonly tabs = h("div", { className: "tabs group" });

  private readonly changesPane = h("div", { className: "stack changes-tab" });

  private readonly discussionPane = h("div", { className: "stack" });

  private readonly reviewsPane = h("div", { className: "stack" });

  private readonly textarea: HTMLTextAreaElement;

  private readonly preview = h("div", { className: "render surface pad" });

  private readonly editorActions = h("div", { className: "row split" });

  private readonly previewToggle: HTMLButtonElement;

  private readonly threadList = h("div", { className: "stack mrthreads" });

  private shownChanges: MergeRequestChanges | null = null;

  private shownOpen = true;

  private shownThreads: readonly unknown[] = [];

  public constructor(ctrl: UiController, projectId: string, number: number) {
    this.ctrl = ctrl;
    this.projectId = projectId;
    this.number = number;
    this.key = `${projectId}:${number}`;
    this.draft = generalDraftFor(this.key);
    this.commits = new CommitPane(ctrl, projectId, number);
    this.diff = new DiffPane(ctrl, (reference, text) => this.appendGeneral(`\`${reference}\`\n\n${text}`));
    this.textarea = h("textarea", {
      id: "general-comment-box",
      rows: 5,
      value: this.draft.body,
      placeholder: "Write a general comment on this MR...",
      attrs: { "aria-label": "General MR comment" },
      on: {
        input: () => {
          this.draft.body = this.textarea.value;
        },
        keydown: (event) => {
          const key = event as KeyboardEvent;

          if ((key.ctrlKey || key.metaKey) && key.key === "Enter") {
            key.preventDefault();
            void this.postGeneral();
          }
        },
      },
    });
    this.previewToggle = h("button", {
      id: "mr-preview",
      className: "quiet compact",
      type: "button",
      on: {
        click: () => {
          this.draft.preview = !this.draft.preview;
          this.ctrl.store.update({});
        },
      },
    });
    replaceContent(
      this.discussionPane,
      h("div", { className: "split wrap" }, h("strong", null, "Discussion"),
        h("button", { className: "compact", type: "button", on: { click: () => this.focusGeneral() } }, "Jump to comment ↓")),
      this.threadList,
      h(
        "section",
        { className: "surface pad stack" },
        h("div", { className: "split" }, h("h3", null, "General MR comment"), this.previewToggle),
        this.textarea,
        this.preview,
        this.editorActions,
      ),
    );
    this.element = h(
      "div",
      { className: "page mrpage" },
      this.header,
      this.tabs,
      this.changesPane,
      this.commits.element,
      this.discussionPane,
      this.reviewsPane,
    );
  }

  public render(state: AppState): void {
    const changes = state.mrChanges;
    const mr = changes?.mr ?? this.listRecord(state);
    const project = state.projects.find((entry) => entry.id === this.projectId) ?? null;
    const runs = state.runs.filter((run) => run.projectId === this.projectId && run.mrNumber === this.number);
    const open = mr === null || mr.state === "open";

    this.renderHeader(state, project, mr);
    this.commits.render(state, mr?.headSha ?? "", runs);
    this.renderTabs(state, runs);
    this.changesPane.hidden = state.mrTab !== "changes";
    this.discussionPane.hidden = state.mrTab !== "discussion";
    this.reviewsPane.hidden = state.mrTab !== "reviews";
    this.renderChanges(state, changes, open);
    this.renderDiscussion(state, open);
    this.renderReviews(state, project, mr, runs);
  }

  public focusGeneral(): void {
    this.draft.preview = false;
    this.ctrl.selectMrTab("discussion");
    this.textarea.focus();
    this.textarea.scrollIntoView({ block: "center" });
  }

  public moveFile(delta: number): void {
    this.diff.moveFocus(delta);
  }

  public closeComposer(): boolean {
    return this.diff.closeComposer();
  }

  private listRecord(state: AppState): MergeRequestRecord | null {
    return state.mergeRequests.find((mr) => mr.projectId === this.projectId && mr.number === this.number) ?? null;
  }

  private renderHeader(state: AppState, project: ProjectSummary | null, mr: MergeRequestRecord | null): void {
    const gitlab = project?.effectivePlatform === "gitlab";
    const open = mr === null || mr.state === "open";

    replaceContent(
      this.header,
      h(
        "div",
        { className: "hero" },
        h(
          "div",
          null,
          h(
            "div",
            { className: "overline slashes" },
            `${(project?.effectivePlatform ?? "").toUpperCase()} · ${project?.remotePath ?? project?.name ?? ""}`,
          ),
          h("h1", null, `#${this.number} ${mr === null ? "" : visibleText(mr.title)}`),
          mr === null
            ? h("div", { className: "row meta" }, "Loading merge request…")
            : h(
                "div",
                { className: "row meta wrap mono" },
                h(
                  "span",
                  { className: `tag ${mr.state === "open" && !mr.draft ? "ok" : "warn"}` },
                  mr.state === "open" && mr.draft ? "Draft" : mr.state,
                ),
                mr.author ? h("span", null, `@${mr.author}`) : null,
                h("span", null, `${mr.sourceBranch} → ${mr.targetBranch}`),
                h("span", null, mr.headSha.slice(0, 10)),
                renderSizeCell(mr, state.mrLoading || state.mrChangesLoading, state.mrSizeProblem),
              ),
        ),
        h(
          "div",
          { className: "actions" },
          h(
            "button",
            {
              id: "mr-run-review",
              className: "primary",
              type: "button",
              disabled: project === null || mr === null || !open,
              on: {
                click: () => {
                  if (project !== null && mr !== null) this.ctrl.openRunSetupDialog(project, mr);
                },
              },
            },
            "Run review",
          ),
          h(
            "button",
            {
              id: "mr-open",
              type: "button",
              disabled: mr === null,
              on: {
                click: () => {
                  if (mr !== null) void this.openExternal(mr.webUrl);
                },
              },
            },
            `Open on ${gitlab ? "GitLab" : "GitHub"}`,
          ),
          h(
            "button",
            {
              id: "mr-refresh",
              type: "button",
              disabled: state.mrChangesLoading,
              on: {
                click: () => {
                  this.commits.reset();
                  void this.ctrl.refreshChanges(true);
                  void this.ctrl.refreshDiscussions(this.projectId, this.number, true);
                },
              },
            },
            state.mrChangesLoading ? "Refreshing..." : "Refresh",
          ),
          h("button", { id: "mr-back", type: "button", on: { click: () => this.ctrl.navigate("mrs") } }, "Active MRs"),
        ),
      ),
      this.renderNotices(state),
    );
  }

  private renderNotices(state: AppState): HTMLElement[] {
    const notices: HTMLElement[] = [];
    const changes = state.mrChanges;
    const listed = this.listRecord(state);

    if (state.mrChangesProblem !== null) {
      notices.push(
        h(
          "div",
          { className: "notice bad-box group split row wrap", attrs: { role: "alert" } },
          h("span", null, `Could not load changes: ${state.mrChangesProblem}`),
          h(
            "button",
            { id: "mr-retry", className: "compact", type: "button", on: { click: () => void this.ctrl.refreshChanges(true) } },
            "Retry",
          ),
        ),
      );
    }

    if (changes === null) return notices;

    const warn = (text: string): HTMLElement => h("div", { className: "notice warn-box group" }, text);
    const total = changes.mr.changedFiles;
    const shown = changes.files.length;

    if (state.mrChangesStale) {
      notices.push(
        warn(
          state.mrChangesLoading
            ? "Showing cached revision · verifying latest commits…"
            : "Showing cached revision · latest commits could not be verified.",
        ),
      );
    }

    if (listed !== null && listed.headSha !== changes.mr.headSha) {
      notices.push(warn("New commits were pushed. Refresh to see them."));
    }

    if (changes.mr.state !== "open") {
      notices.push(warn(`This MR is ${changes.mr.state}. Comments and new reviews are off.`));
    }

    if (total === null) {
      notices.push(warn(`Showing ${formatCount(shown)} files. The platform did not give a total.`));
    } else if (total > shown) {
      notices.push(
        warn(`Showing ${formatCount(shown)} of ${formatCount(total)} files. The platform did not return the rest.`),
      );
    }

    return notices;
  }

  private renderTabs(state: AppState, runs: readonly ReviewRunSummary[]): void {
    const mine = state.discussionsKey === this.key;
    const hasCount =
      mine && (state.discussionsFetchedAt !== null || (!state.discussionsLoading && state.discussionsProblem === null));
    const threadCount = !mine
      ? "…"
      : state.discussionsProblem !== null && state.discussionsFetchedAt === null
        ? "?"
        : hasCount
          ? String(state.discussions.length)
          : "…";
    const tab = (id: MrTab, label: string, count: string): HTMLElement =>
      h(
        "button",
        {
          id: `mr-tab-${id}`,
          type: "button",
          attrs: { "aria-pressed": state.mrTab === id ? "true" : "false" },
          on: { click: () => this.ctrl.selectMrTab(id) },
        },
        label,
        count ? h("code", null, count) : null,
      );

    replaceContent(
      this.tabs,
      tab("changes", "Changes", state.mrChanges === null ? "…" : String(state.mrChanges.files.length)),
      tab("commits", "Commits", this.commits.count),
      tab("discussion", "Discussion", threadCount),
      tab("reviews", "Reviews", String(runs.length)),
    );
  }

  private renderChanges(state: AppState, changes: MergeRequestChanges | null, open: boolean): void {
    if (changes === null) {
      this.shownChanges = null;
      replaceContent(
        this.changesPane,
        state.mrChangesLoading ? h("div", { className: "surface empty" }, h("h3", null, "Loading changes…")) : null,
      );

      return;
    }

    if (changes === this.shownChanges && open === this.shownOpen) return;

    const previousDescription = this.shownChanges?.mr.description.trim() ?? null;
    const description = changes.mr.description.trim();

    this.shownChanges = changes;
    this.shownOpen = open;
    this.diff.show(changes, open);

    if (
      previousDescription === description &&
      this.diff.element.parentElement === this.changesPane &&
      this.changesPane.firstElementChild !== null
    ) {
      return;
    }

    const summary = h("details", { className: "mrdesc", hidden: description === "" },
      h("summary", null, "Description"),
    );

    summary.addEventListener("toggle", () => {
      if (summary.open && summary.childElementCount === 1) {
        summary.appendChild(h("div", { className: "render" }, renderMarkdown(description)));
      }
    });
    if (this.diff.element.parentElement === this.changesPane && this.changesPane.firstElementChild !== null) {
      this.changesPane.firstElementChild.replaceWith(summary);
    } else {
      replaceContent(this.changesPane, summary, this.diff.element);
    }
  }

  private renderDiscussion(state: AppState, open: boolean): void {
    this.textarea.hidden = this.draft.preview;
    this.preview.hidden = !this.draft.preview;

    if (this.draft.preview) replaceContent(this.preview, renderMarkdown(this.draft.body));

    this.previewToggle.textContent = this.draft.preview ? "Write" : "Preview";

    replaceContent(
      this.editorActions,
      h("span", { className: "subtle mono" }, "Ctrl+Enter posts"),
      h(
        "button",
        {
          id: "mr-post-general",
          className: "primary compact",
          type: "button",
          disabled: this.draft.posting || !open,
          on: { click: () => void this.postGeneral() },
        },
        this.draft.posting ? "Posting..." : "Post general comment",
      ),
    );

    const mine = state.discussionsKey === this.key;
    const loading = !mine || state.discussionsLoading;
    const threads = mine ? state.discussions : [];
    const problem = mine ? state.discussionsProblem : null;
    const stale = mine && state.discussionsStale;
    const signature = [threads, problem, loading, stale];

    if (signature.every((value, index) => value === this.shownThreads[index])) return;

    this.shownThreads = signature;
    replaceContent(
      this.threadList,
      problem !== null
        ? h(
            "div",
            { className: "notice bad-box row split wrap" },
            h("span", null, `Could not load discussion: ${problem}`),
            h(
              "button",
              {
                className: "compact",
                type: "button",
                on: { click: () => void this.ctrl.refreshDiscussions(this.projectId, this.number, true) },
              },
              "Retry",
            ),
          )
        : null,
      stale
        ? h(
            "div",
            { className: "notice warn-box" },
            loading ? "Showing cached discussion · refreshing…" : "Showing cached discussion · refresh to check for new comments.",
          )
        : null,
      loading && threads.length === 0 ? h("span", { className: "muted" }, "Loading discussion…") : null,
      !loading && problem === null && threads.length === 0 ? h("span", { className: "muted" }, "No comments yet.") : null,
      threads.map((thread) => ({
        ...thread,
        notes: [...thread.notes].sort((a, b) => Date.parse(a.createdAt ?? "") - Date.parse(b.createdAt ?? "")),
      })).sort((a, b) => Date.parse(a.notes[0]?.createdAt ?? "") - Date.parse(b.notes[0]?.createdAt ?? ""))
        .map((thread) => this.renderThread(thread)),
    );
  }

  private renderThread(thread: DiscussionThread): HTMLElement {
    const file = thread.file;

    return h(
      "div",
      { className: "surface pad stack tight" },
      file !== null || thread.resolved !== null
        ? h(
            "div",
            { className: "row split wrap" },
            file !== null
              ? h(
                  "button",
                  {
                    className: "quiet compact mono",
                    type: "button",
                    on: { click: () => this.showFile(file) },
                  },
                  visibleText(thread.startLine === null ? file : `${file}:${thread.startLine}`),
                )
              : h("span"),
            thread.resolved === null
              ? null
              : h("span", { className: `tag ${thread.resolved ? "ok" : "warn"}` }, thread.resolved ? "Resolved" : "Unresolved"),
          )
        : null,
      thread.notes.map((note) =>
        h(
          "div",
          { className: "thread stack tight" },
          h(
            "div",
            { className: "row tight split" },
            h("strong", null, note.author ?? "user"),
            h("span", { className: "subtle mono", title: note.createdAt ?? "" }, relativeTime(note.createdAt)),
          ),
          h("div", { className: "render" }, renderMarkdown(discussionBody(note.body))),
        ),
      ),
    );
  }

  private renderReviews(
    state: AppState,
    project: ProjectSummary | null,
    mr: MergeRequestRecord | null,
    runs: readonly ReviewRunSummary[],
  ): void {
    if (runs.length === 0) {
      replaceContent(
        this.reviewsPane,
        state.runs.length >= RUN_LIMIT ? this.runLimitNote() : null,
        h(
          "div",
          { className: "surface empty" },
          h("p", { className: "muted" }, "No review runs for this MR yet."),
          h(
            "button",
            {
              id: "mr-first-review",
              className: "primary",
              type: "button",
              disabled: project === null || mr === null || mr.state !== "open",
              on: {
                click: () => {
                  if (project !== null && mr !== null) this.ctrl.openRunSetupDialog(project, mr);
                },
              },
            },
            "Run review",
          ),
        ),
      );

      return;
    }

    replaceContent(
      this.reviewsPane,
      state.runs.length >= RUN_LIMIT ? this.runLimitNote() : null,
      h(
        "section",
        { className: "surface" },
        runs.map((run) =>
          h(
            "div",
            { className: "listrow mrrun" },
            h(
              "span",
              { className: `tag ${run.state === "succeeded" ? "ok" : run.state === "failed" ? "bad" : "warn"}` },
              run.state,
            ),
            h(
              "button",
              {
                id: `mr-run-${run.id}`,
                className: "title",
                type: "button",
                on: { click: () => void this.ctrl.openRun(run.id) },
              },
              `${run.reviewerModel ?? "Model unavailable"} · ${relativeTime(run.createdAt)}`,
            ),
            h(
              "span",
              { className: "subtle mono" },
              run.findingCount === null ? "—" : `${run.findingCount} ${run.findingCount === 1 ? "finding" : "findings"}`,
            ),
            mr !== null && run.headSha !== mr.headSha ? h("span", { className: "tag warn" }, "outdated") : h("span"),
          ),
        ),
      ),
    );
  }

  private runLimitNote(): HTMLElement {
    return h("div", { className: "notice warn-box" }, `Showing runs from the project's latest ${RUN_LIMIT}`);
  }

  private showFile(path: string): void {
    this.ctrl.selectMrTab("changes");

    if (this.shownChanges === null) {
      this.ctrl.store.notify("Changes are not loaded yet");

      return;
    }

    if (!this.diff.openFile(path)) this.ctrl.store.notify(`${path} is not in this diff`);
  }

  private appendGeneral(text: string): void {
    this.draft.body = this.draft.body.trim() === "" ? text : `${this.draft.body.trimEnd()}\n\n${text}`;
    this.textarea.value = this.draft.body;
    this.focusGeneral();
  }

  private async openExternal(url: string): Promise<void> {
    try {
      await this.ctrl.api.openExternal(this.projectId, url);
    } catch (error) {
      this.ctrl.store.notify(error instanceof Error ? error.message : String(error));
    }
  }

  private async postGeneral(): Promise<void> {
    const draft = this.draft;
    const body = draft.body.trim();

    if (draft.posting || !this.shownOpen) return;

    if (body === "") {
      this.ctrl.store.notify("Write a comment first");

      return;
    }

    draft.posting = true;
    this.ctrl.store.update({});

    try {
      const record = await this.ctrl.api.postGeneralComment(this.projectId, this.number, {
        requestId: draft.requestId,
        body,
      });

      draft.requestId = crypto.randomUUID();

      if (record.state === "posted" && record.body === body) {
        draft.body = "";
        draft.preview = false;
        this.textarea.value = "";
        this.ctrl.store.notify("General comment posted");
      } else if (record.state === "posted") {
        this.ctrl.store.notify("An earlier attempt was already posted with other text; check the discussion");
      } else {
        this.ctrl.store.notify(`Delivery unknown: ${record.error ?? "check the discussion before posting again"}`);
      }

      await this.ctrl.refreshDiscussions(this.projectId, this.number, true);
    } catch (error) {
      if (error instanceof ApiFailure) draft.requestId = crypto.randomUUID();

      this.ctrl.store.notify(error instanceof Error ? error.message : String(error));
    } finally {
      draft.posting = false;
      this.ctrl.store.update({});
    }
  }
}

export function renderMergeRequestView(state: AppState, ctrl: UiController): HTMLElement {
  const active = state.activeMr;

  if (active === null) {
    return h(
      "div",
      { className: "page" },
      h(
        "div",
        { className: "surface empty" },
        h("h3", null, "No merge request selected"),
        h("button", { type: "button", on: { click: () => ctrl.navigate("mrs") } }, "Active MRs"),
      ),
    );
  }

  if (currentPage === null || currentPage.key !== `${active.projectId}:${active.number}`) {
    currentPage = new MergeRequestPage(ctrl, active.projectId, active.number);
  }

  currentPage.render(state);

  return currentPage.element;
}

export function focusGeneralComment(): void {
  currentPage?.focusGeneral();
}

export function moveFileFocus(delta: number): void {
  currentPage?.moveFile(delta);
}

export function closeLineComposer(): void {
  currentPage?.closeComposer();
}
