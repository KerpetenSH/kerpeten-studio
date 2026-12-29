import type { AppState } from "../core/store.ts";
import { h, replaceContent } from "../core/dom.ts";
import type { UiController } from "./types.ts";

export function renderRail(rail: HTMLElement, state: AppState, ctrl: UiController): void {
  const activeProject = state.projects.find((p) => p.id === state.activeProjectId) ?? null;
  const recentRuns = state.runs.slice(0, 4);
  const openMrCount = state.mergeRequests.length;

  const kerpetenTool = state.system?.tools.find((t) => t.name === "kerpeten");
  const ghTool = state.system?.tools.find((t) => t.name === "gh");
  const glabTool = state.system?.tools.find((t) => t.name === "glab");
  const chatgptOk = state.system?.accounts.chatgpt.loggedIn ?? false;

  const projectSelect = h(
    "select",
    {
      attrs: { "aria-label": "Active project" },
      on: {
        change: (event) => {
          const id = (event.target as HTMLSelectElement).value;

          if (id) void ctrl.selectProject(id, false);
        },
      },
    },
    state.projects.length === 0
      ? h("option", { value: "" }, "No projects yet")
      : state.projects.map((project) =>
          h(
            "option",
            { value: project.id, selected: project.id === state.activeProjectId },
            project.name,
          ),
        ),
  );

  const navItem = (label: string, view: AppState["view"], badge?: string, shortcut?: string) =>
    h(
      "button",
      {
        className: "nav",
        type: "button",
        attrs: {
          "aria-current":
            state.view === view || (view === "runs" && state.view === "result") || (view === "mrs" && state.view === "mr")
              ? "page"
              : null,
        },
        on: { click: () => ctrl.navigate(view) },
      },
      label,
      badge !== undefined ? h("span", { className: "tag" }, badge) : null,
      shortcut !== undefined && badge === undefined ? h("kbd", { className: "tag" }, shortcut) : null,
    );

  const statusPill = (label: string, ok: boolean, titleText: string) =>
    h(
      "span",
      { className: `inline ${ok ? "ok" : "warn"}`, title: titleText },
      h("span", { className: "dot" }),
      label,
    );

  const scrollTop = rail.querySelector(".rail-menu")?.scrollTop ?? 0;
  const menu = h(
    "div",
    { className: "rail-menu" },
    h(
      "div",
      { className: "brand" },
      h("img", { src: "/favicon.svg", alt: "" }),
      h("span", null, "kerpeten"),
      h("code", null, "STUDIO"),
    ),
    h(
      "div",
      { className: "context" },
      h("span", { className: "overline" }, "Active project"),
      projectSelect,
      activeProject
        ? h(
            "code",
            { title: `${activeProject.path} (${activeProject.effectivePlatform})` },
            `${activeProject.effectivePlatform} · ${activeProject.currentBranch ?? "detached"}`,
          )
        : h("code", null, "Add a folder in Projects"),
    ),
    h(
      "div",
      null,
      h("div", { className: "overline" }, "Workspace"),
      h(
        "nav",
        null,
        navItem("Projects", "projects", state.projects.length > 0 ? String(state.projects.length) : undefined, "1"),
        navItem("Active MRs", "mrs", openMrCount > 0 ? String(openMrCount) : undefined, "2"),
        navItem("Review runs", "runs", state.runs.length > 0 ? String(state.runs.length) : undefined, "3"),
        navItem("Studio defaults", "defaults", undefined, "4"),
      ),
    ),
    recentRuns.length > 0
      ? h(
          "div",
          { className: "history" },
          h("div", { className: "overline" }, "Recent runs"),
          h(
            "nav",
            null,
            recentRuns.map((run) =>
              h(
                "button",
                {
                  className: "nav recent",
                  title: `#${run.mrNumber} ${run.mrTitle}`,
                  type: "button",
                  attrs: { "aria-current": state.view === "result" && state.activeRunId === run.id ? "page" : null },
                  on: { click: () => void ctrl.openRun(run.id) },
                },
                h("span", {
                  className: `dot ${run.state === "succeeded" ? "ok" : run.state === "failed" ? "bad" : run.state === "running" || run.state === "preparing" ? "orange" : "warn"}`,
                }),
                h("span", { className: "truncate" }, `#${run.mrNumber} ${run.mrTitle}`),
                h("code", null, run.findingCount === null ? run.state : `${run.findingCount}f`),
              ),
            ),
          ),
        )
      : null,
  );

  replaceContent(
    rail,
    menu,
    h(
      "div",
      { className: "bottom" },
      h(
        "div",
        { className: "status" },
        statusPill(
          "kerpeten",
          kerpetenTool?.ok ?? false,
          kerpetenTool ? `${kerpetenTool.version ?? "missing"} (${kerpetenTool.path ?? kerpetenTool.detail ?? ""})` : "Checking",
        ),
        statusPill("gh", ghTool?.ok ?? false, ghTool?.version ?? ghTool?.detail ?? "Checking"),
        statusPill("glab", glabTool?.ok ?? false, glabTool?.version ?? glabTool?.detail ?? "Checking"),
        statusPill("ChatGPT", chatgptOk, state.system?.accounts.chatgpt.detail ?? "kerpeten auth status"),
      ),
      h(
        "div",
        { className: "row split" },
        h(
          "button",
          {
            className: "quiet compact grow",
            type: "button",
            on: { click: () => ctrl.toggleTheme() },
          },
          state.theme === "dark" ? "Light theme" : "Dark theme",
        ),
        h(
          "button",
          {
            className: "quiet compact",
            type: "button",
            title: "Keyboard shortcuts (?)",
            on: { click: () => ctrl.openHelpDialog() },
          },
          "?",
        ),
      ),
    ),
  );
  if (scrollTop > 0) menu.scrollTop = scrollTop;
}

export function renderTopBar(state: AppState, ctrl: UiController): HTMLElement {
  const activeProject = state.projects.find((p) => p.id === state.activeProjectId) ?? null;
  const viewLabels: Record<AppState["view"], string> = {
    projects: "Projects",
    mrs: "Active MRs",
    mr: state.activeMr ? `MR #${state.activeMr.number}` : "Merge request",
    runs: "Review runs",
    result: state.activeRunDetail ? `Run #${state.activeRunDetail.mrNumber}` : "Review result",
    defaults: "Studio defaults",
  };

  const ghAccount = state.system?.accounts.github[0]?.account;
  const glabAccount = state.system?.accounts.gitlab[0]?.account;
  const accountSummary = [ghAccount ? `gh: @${ghAccount}` : null, glabAccount ? `glab: @${glabAccount}` : null]
    .filter(Boolean)
    .join(" · ");

  return h(
    "header",
    { className: "top split" },
    h(
      "div",
      { className: "row tight" },
      h("span", null, activeProject ? activeProject.name : "Workspace"),
      h("span", null, "/"),
      h("strong", null, viewLabels[state.view]),
    ),
    h(
      "div",
      { className: "row tight" },
      accountSummary ? h("span", { className: "mono subtle" }, accountSummary) : null,
      h("span", { className: "tag" }, "Local Studio · Dry-run first"),
      h(
        "button",
        {
          className: "quiet compact",
          type: "button",
          on: { click: () => void ctrl.refreshSystem(true) },
        },
        "Recheck CLI",
      ),
    ),
  );
}
