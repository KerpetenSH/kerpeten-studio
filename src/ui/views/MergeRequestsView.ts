import type { MergeRequestRecord, ProjectSummary } from "../../shared/types/api.ts";
import { h, relativeTime } from "../core/dom.ts";
import type { AppState } from "../core/store.ts";
import { renderSizeCell } from "./MergeRequestSizeCell.ts";
import type { UiController } from "./types.ts";

let mrSearch = "";
let draftFilter = "all";
let reviewedFilter = "all";

export function renderMergeRequestsView(state: AppState, ctrl: UiController): HTMLElement {
  const activeProject = state.projects.find((p) => p.id === state.activeProjectId) ?? null;
  const page = h("div", { className: "page" });

  if (activeProject === null) {
    page.appendChild(
      h(
        "div",
        { className: "surface empty" },
        h("h2", null, "Select a project first"),
        h("p", { className: "muted" }, "Add a workspace folder in Projects to list open pull requests and merge requests."),
        h("button", { className: "primary", type: "button", on: { click: () => ctrl.navigate("projects") } }, "Go to Projects"),
      ),
    );

    return page;
  }

  const filtered = state.mergeRequests.filter((mr) => {
    if (draftFilter === "ready" && mr.draft) return false;

    if (draftFilter === "draft" && !mr.draft) return false;

    if (reviewedFilter === "reviewed" && mr.latestRun === null) return false;

    if (reviewedFilter === "unreviewed" && mr.latestRun !== null) return false;

    if (mrSearch.trim() !== "") {
      const q = mrSearch.trim().toLowerCase();
      const hay = `#${mr.number} ${mr.title} ${mr.author ?? ""} ${mr.sourceBranch} ${mr.targetBranch}`.toLowerCase();

      if (!hay.includes(q)) return false;
    }

    return true;
  });

  page.appendChild(
    h(
      "div",
      { className: "hero" },
      h(
        "div",
        null,
        h("div", { className: "overline slashes" }, `${activeProject.effectivePlatform.toUpperCase()} · ${activeProject.remotePath ?? activeProject.name}`),
        h("h1", null, "Active MRs"),
        h(
          "div",
          { className: "row meta wrap" },
          h("span", null, `${state.mergeRequests.length} open`),
          state.mrFetchedAt ? h("span", null, `updated ${relativeTime(state.mrFetchedAt)}`) : null,
          state.mrStale
            ? h("span", { className: "tag warn" }, state.mrLoading ? "cached · refreshing…" : "stale cache")
            : null,
        ),
      ),
      h(
        "div",
        { className: "actions" },
        h(
          "button",
          {
            type: "button",
            disabled: state.mrLoading,
            on: { click: () => void ctrl.refreshMergeRequests(true) },
          },
          state.mrLoading ? "Refreshing..." : "Refresh MRs",
        ),
      ),
    ),
  );

  if (state.mrProblem !== null) {
    page.appendChild(h("div", { className: "notice bad-box group" }, `Could not refresh MRs: ${state.mrProblem}`));
  }

  if (state.mrSizeProblem !== null) {
    page.appendChild(h("div", { className: "notice warn-box group" }, `MR sizes could not be loaded: ${state.mrSizeProblem}`));
  }

  page.appendChild(
    h(
      "div",
      { className: "filter" },
      h(
        "div",
        { className: "search" },
        h("input", {
          id: "mrs-search",
          type: "search",
          placeholder: "Filter by #number, title, author, or branch...",
          value: mrSearch,
          on: {
            input: (event) => {
              mrSearch = (event.target as HTMLInputElement).value;
              ctrl.store.update({});
            },
          },
        }),
        h("kbd", null, "/"),
      ),
      h(
        "select",
        {
          on: {
            change: (event) => {
              draftFilter = (event.target as HTMLSelectElement).value;
              ctrl.store.update({});
            },
          },
        },
        h("option", { value: "all", selected: draftFilter === "all" }, "All states"),
        h("option", { value: "ready", selected: draftFilter === "ready" }, "Ready"),
        h("option", { value: "draft", selected: draftFilter === "draft" }, "Draft"),
      ),
      h(
        "select",
        {
          on: {
            change: (event) => {
              reviewedFilter = (event.target as HTMLSelectElement).value;
              ctrl.store.update({});
            },
          },
        },
        h("option", { value: "all", selected: reviewedFilter === "all" }, "Reviewed & unreviewed"),
        h("option", { value: "reviewed", selected: reviewedFilter === "reviewed" }, "Reviewed in Studio"),
        h("option", { value: "unreviewed", selected: reviewedFilter === "unreviewed" }, "Not reviewed yet"),
      ),
    ),
  );

  if (state.mergeRequests.length === 0) {
    page.appendChild(
      h(
        "div",
        { className: "surface empty" },
        h("h3", null, state.mrLoading ? "Loading open MRs..." : "No open MRs found"),
        h("p", { className: "muted" }, "Make sure gh or glab is authenticated for this project's remote host."),
      ),
    );

    return page;
  }

  if (filtered.length === 0) {
    page.appendChild(h("div", { className: "surface empty" }, h("h3", null, "No MRs match these filters")));

    return page;
  }

  const list = h("section", { className: "surface" });

  for (const mr of filtered) {
    list.appendChild(renderMrRow(activeProject, mr, state, ctrl));
  }

  page.appendChild(list);

  return page;
}

function renderMrRow(project: ProjectSummary, mr: MergeRequestRecord, state: AppState, ctrl: UiController): HTMLElement {
  const latest = mr.latestRun;
  const outdated = latest !== null && latest.headSha !== mr.headSha;
  const runCell =
    latest === null
      ? h("span", { className: "subtle mono" }, "No Studio run")
      : h(
          "button",
          {
            className: "quiet compact",
            type: "button",
            on: { click: () => void ctrl.openRun(latest.id) },
          },
          h(
            "span",
            {
              className: `tag ${latest.state === "succeeded" ? "ok" : latest.state === "failed" ? "bad" : latest.state === "running" || latest.state === "preparing" ? "orange" : "warn"}`,
            },
            latest.state === "succeeded" || latest.state === "partial"
              ? `${latest.findingCount ?? 0} findings${latest.highestScore !== null ? ` · max ${latest.highestScore}` : ""}`
              : latest.state,
          ),
          outdated ? h("span", { className: "tag warn" }, "outdated") : null,
        );

  return h(
    "div",
    { className: "listrow mr" },
    h(
      "div",
      { className: "stack" },
      h(
        "div",
        { className: "row tight wrap" },
        h("span", { className: "mono orange" }, `#${mr.number}`),
        h(
          "button",
          {
            className: "title",
            type: "button",
            on: { click: () => void ctrl.openMergeRequest(project.id, mr.number, "changes") },
          },
          mr.title,
        ),
        mr.draft ? h("span", { className: "tag warn" }, "Draft") : null,
      ),
      h(
        "div",
        { className: "row tight wrap subtle mono" },
        mr.author ? h("span", null, `@${mr.author}`) : null,
        h("span", null, `${mr.sourceBranch} → ${mr.targetBranch}`),
        h("span", null, mr.headSha.slice(0, 10)),
        h("span", { title: mr.platformUpdatedAt }, relativeTime(mr.platformUpdatedAt)),
      ),
    ),
    renderSizeCell(mr, state.mrLoading, state.mrSizeProblem),
    runCell,
    h(
      "div",
      { className: "row tight wrap" },
      h(
        "button",
        {
          className: "compact",
          type: "button",
          on: { click: () => void ctrl.openMergeRequest(project.id, mr.number, "changes") },
        },
        "Changes",
      ),
      h(
        "button",
        {
          className: "compact",
          type: "button",
          on: { click: () => void ctrl.openMergeRequest(project.id, mr.number, "discussion") },
        },
        "Discuss",
      ),
      h(
        "button",
        {
          className: "compact primary",
          type: "button",
          on: { click: () => ctrl.openRunSetupDialog(project, mr) },
        },
        "Run review",
      ),
    ),
  );
}
