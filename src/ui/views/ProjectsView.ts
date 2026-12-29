import type {
  ConfigMode,
  McpMode,
  ProjectDetail,
  ProjectSummary,
  ReviewMdMode,
  SkillsMode,
} from "../../shared/types/api.ts";
import { h, relativeTime, replaceContent } from "../core/dom.ts";
import type { AppState } from "../core/store.ts";
import type { UiController } from "./types.ts";

let searchText = "";
let platformFilter = "all";

export function renderProjectsView(state: AppState, ctrl: UiController): HTMLElement {
  const filtered = state.projects.filter((project) => {
    if (platformFilter !== "all" && project.effectivePlatform !== platformFilter) return false;

    if (searchText.trim() !== "") {
      const q = searchText.trim().toLowerCase();
      const hay = `${project.name} ${project.path} ${project.currentBranch ?? ""} ${project.remotePath ?? ""}`.toLowerCase();

      if (!hay.includes(q)) return false;
    }

    return true;
  });

  const rootsById = new Map(state.roots.map((root) => [root.id, root]));
  const grouped = new Map<string, ProjectSummary[]>();

  for (const project of filtered) {
    const key = project.rootId ?? "__direct__";
    const list = grouped.get(key) ?? [];

    list.push(project);
    grouped.set(key, list);
  }

  const page = h("div", { className: "page" });

  page.appendChild(
    h(
      "div",
      { className: "hero" },
      h(
        "div",
        null,
        h("div", { className: "overline slashes" }, "Workspace Discovery · .git Scanner"),
        h("h1", null, "Projects"),
        h(
          "div",
          { className: "row meta wrap" },
          h("span", null, `${state.projects.length} discovered repositor${state.projects.length === 1 ? "y" : "ies"}`),
          h("span", null, `${state.roots.length} registered folder${state.roots.length === 1 ? "" : "s"}`),
        ),
      ),
      h(
        "div",
        { className: "actions" },
        state.roots.length > 0
          ? h(
              "button",
              {
                type: "button",
                on: {
                  click: async () => {
                    ctrl.store.notify("Rescanning folders...");

                    for (const root of state.roots) {
                      await ctrl.api.scanRoot(root.id);
                    }

                    await ctrl.refreshProjects();
                    ctrl.store.notify("Rescan complete");
                  },
                },
              },
              "Rescan all",
            )
          : null,
        h(
          "button",
          {
            className: "primary",
            type: "button",
            on: { click: () => openAddRootDialog(ctrl) },
          },
          "+ Add project folder",
        ),
      ),
    ),
  );

  page.appendChild(
    h(
      "div",
      { className: "filter" },
      h(
        "div",
        { className: "search" },
        h("input", {
          id: "projects-search",
          type: "search",
          placeholder: "Filter by repository, path, or branch...",
          value: searchText,
          on: {
            input: (event) => {
              searchText = (event.target as HTMLInputElement).value;
              ctrl.store.update({});
            },
          },
        }),
        h("kbd", null, "/"),
      ),
      h(
        "select",
        {
          attrs: { "aria-label": "Platform filter" },
          on: {
            change: (event) => {
              platformFilter = (event.target as HTMLSelectElement).value;
              ctrl.store.update({});
            },
          },
        },
        h("option", { value: "all", selected: platformFilter === "all" }, "All platforms"),
        h("option", { value: "github", selected: platformFilter === "github" }, "GitHub"),
        h("option", { value: "gitlab", selected: platformFilter === "gitlab" }, "GitLab"),
        h("option", { value: "unknown", selected: platformFilter === "unknown" }, "Unknown"),
      ),
    ),
  );

  if (state.roots.length === 0 && state.projects.length === 0) {
    page.appendChild(
      h(
        "div",
        { className: "surface empty" },
        h("h2", null, "Add a workspace folder or Git repository"),
        h(
          "p",
          { className: "muted" },
          "Kerpeten Studio scans .git folders to find repositories, inspects their .kerpeten.yml / REVIEW.md / skills / MCPs, and applies your Studio defaults wherever a project leaves them unset.",
        ),
        h(
          "button",
          {
            className: "primary",
            type: "button",
            on: { click: () => openAddRootDialog(ctrl) },
          },
          "Add folder to scan",
        ),
      ),
    );

    return page;
  }

  for (const root of state.roots) {
    const items = grouped.get(root.id) ?? [];

    if (searchText.trim() !== "" && items.length === 0) continue;

    page.appendChild(renderRootGroup(root.path, root.id, root.lastScanAt, root.lastScanProblems, items, ctrl));
    grouped.delete(root.id);
  }

  for (const [key, items] of grouped.entries()) {
    const root = rootsById.get(key);

    page.appendChild(
      renderRootGroup(root?.path ?? "Direct repositories", root?.id ?? null, root?.lastScanAt ?? null, [], items, ctrl),
    );
  }

  if (filtered.length === 0 && state.projects.length > 0) {
    page.appendChild(
      h(
        "div",
        { className: "surface empty" },
        h("h3", null, "No repositories match your filter"),
        h(
          "button",
          {
            type: "button",
            on: {
              click: () => {
                searchText = "";
                platformFilter = "all";
                ctrl.store.update({});
              },
            },
          },
          "Clear filters",
        ),
      ),
    );
  }

  return page;
}

function renderRootGroup(
  title: string,
  rootId: string | null,
  lastScanAt: string | null,
  problems: readonly string[],
  items: readonly ProjectSummary[],
  ctrl: UiController,
): HTMLElement {
  const group = h("section", { className: "surface group" });

  group.appendChild(
    h(
      "header",
      { className: "split wrap" },
      h(
        "div",
        { className: "row tight wrap" },
        h("strong", { className: "mono" }, title),
        h("span", { className: "tag" }, `${items.length} repo${items.length === 1 ? "" : "s"}`),
        lastScanAt ? h("span", { className: "subtle mono" }, `scanned ${relativeTime(lastScanAt)}`) : null,
      ),
      rootId !== null
        ? h(
            "div",
            { className: "row tight" },
            h(
              "button",
              {
                className: "compact",
                type: "button",
                on: {
                  click: async () => {
                    await ctrl.api.scanRoot(rootId);
                    await ctrl.refreshProjects();
                    ctrl.store.notify("Folder rescanned");
                  },
                },
              },
              "Rescan",
            ),
            h(
              "button",
              {
                className: "compact quiet",
                type: "button",
                on: {
                  click: async () => {
                    await ctrl.api.deleteRoot(rootId);
                    await ctrl.refreshProjects();
                    ctrl.store.notify("Folder registration removed (files untouched)");
                  },
                },
              },
              "Remove",
            ),
          )
        : null,
    ),
  );

  if (problems.length > 0) {
    group.appendChild(
      h("div", { className: "notice warn-box" }, `Scan notices: ${problems.slice(0, 3).join(" · ")}`),
    );
  }

  if (items.length === 0) {
    group.appendChild(h("div", { className: "pad muted" }, "No Git repositories found under this folder."));

    return group;
  }

  for (const project of items) {
    group.appendChild(renderProjectRow(project, ctrl));
  }

  return group;
}

function renderProjectRow(project: ProjectSummary, ctrl: UiController): HTMLElement {
  const sourceChip = (label: string, source: string) => {
    const cls =
      source === "project"
        ? "tag ok"
        : source === "studio"
          ? "tag orange"
          : source === "merged" || source === "agents"
            ? "tag info"
            : "tag";

    return h("div", { className: "stack tight" }, h("span", { className: "overline" }, label), h("span", { className: cls }, source));
  };

  return h(
    "div",
    { className: "listrow project" },
    h(
      "div",
      { className: "stack" },
      h(
        "div",
        { className: "row tight wrap" },
        h(
          "button",
          {
            className: "title",
            type: "button",
            on: { click: () => void ctrl.selectProject(project.id, true) },
          },
          project.name,
        ),
        h(
          "span",
          { className: `tag ${project.effectivePlatform === "github" ? "info" : project.effectivePlatform === "gitlab" ? "orange" : "warn"}` },
          project.effectivePlatform,
        ),
        project.missing ? h("span", { className: "tag bad" }, "missing") : null,
      ),
      h("code", { className: "subtle truncate", title: project.path }, project.path),
    ),
    h(
      "div",
      { className: "stack" },
      h("span", { className: "branch" }, project.currentBranch ?? "detached HEAD"),
      h("span", { className: "subtle mono" }, project.openMrCount === null ? "MRs: —" : `${project.openMrCount} open MR`),
    ),
    h(
      "div",
      { className: "sources" },
      sourceChip("Config", project.sourceLabels.config),
      sourceChip("REVIEW.md", project.sourceLabels.reviewMd),
      sourceChip("Skills", project.sourceLabels.skills),
      sourceChip("MCP", project.sourceLabels.mcp),
    ),
    h(
      "div",
      { className: "row tight" },
      h(
        "button",
        {
          className: "compact",
          type: "button",
          on: { click: () => void openProjectSettingsDialog(project.id, ctrl) },
        },
        "Setup",
      ),
      h(
        "button",
        {
          className: "compact primary",
          type: "button",
          on: { click: () => void ctrl.selectProject(project.id, true) },
        },
        "MRs →",
      ),
    ),
  );
}

function openAddRootDialog(ctrl: UiController): void {
  let currentPath = "";
  let maxDepth = 5;
  let nested = false;
  let browsing = false;
  let directories: string[] = [];
  let parentPath: string | null = null;
  let errorText = "";

  const container = h("div", { className: "stack" });

  const render = (): void => {
    replaceContent(
      container,
      h(
        "div",
        { className: "split" },
        h("h2", null, "Add project folder"),
        h("button", { className: "quiet compact", type: "button", on: { click: () => ctrl.closeModal() } }, "Close"),
      ),
      h(
        "p",
        { className: "muted" },
        "Select a workspace directory containing multiple Git repos or a single repository folder. Studio scans .git folders without modifying your files.",
      ),
      h(
        "label",
        { className: "field" },
        "Folder path",
        h(
          "div",
          { className: "row tight" },
          h("input", {
            className: "grow mono",
            value: currentPath,
            placeholder: "/home/user/workspace",
            on: {
              input: (event) => {
                currentPath = (event.target as HTMLInputElement).value;
              },
            },
          }),
          h(
            "button",
            {
              type: "button",
              on: { click: () => void loadDir(currentPath || undefined) },
            },
            "Browse",
          ),
        ),
      ),
      browsing
        ? h(
            "div",
            { className: "stack tight" },
            h(
              "div",
              { className: "split" },
              h("span", { className: "overline" }, `Directories in ${currentPath}`),
              parentPath !== null
                ? h(
                    "button",
                    {
                      className: "compact",
                      type: "button",
                      on: { click: () => void loadDir(parentPath!) },
                    },
                    "↑ Up",
                  )
                : null,
            ),
            h(
              "div",
              { className: "dir-list" },
              directories.length === 0
                ? h("div", { className: "pad muted" }, "No subdirectories")
                : directories.map((name) =>
                    h(
                      "button",
                      {
                        className: "dir-item",
                        type: "button",
                        on: { click: () => void loadDir(`${currentPath.replace(/\/$/, "")}/${name}`) },
                      },
                      `${name}/`,
                    ),
                  ),
            ),
          )
        : null,
      h(
        "div",
        { className: "fields" },
        h(
          "label",
          { className: "field" },
          "Max scan depth (0 = single repo only)",
          h("input", {
            type: "number",
            min: 0,
            max: 10,
            value: String(maxDepth),
            on: {
              input: (event) => {
                maxDepth = Number.parseInt((event.target as HTMLInputElement).value, 10) || 0;
              },
            },
          }),
        ),
        h(
          "label",
          { className: "check" },
          h("input", {
            type: "checkbox",
            checked: nested,
            on: {
              change: (event) => {
                nested = (event.target as HTMLInputElement).checked;
              },
            },
          }),
          "Descend into nested repositories",
        ),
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
            on: {
              click: async () => {
                if (currentPath.trim() === "") {
                  errorText = "Enter or browse to a folder path";
                  render();

                  return;
                }

                try {
                  errorText = "";
                  await ctrl.api.addRoot({ path: currentPath.trim(), maxDepth, nested });
                  await ctrl.refreshProjects();
                  ctrl.closeModal();
                  ctrl.store.notify("Workspace scanned and added");
                } catch (error) {
                  errorText = error instanceof Error ? error.message : String(error);
                  render();
                }
              },
            },
          },
          "Scan & Add",
        ),
      ),
    );
  };

  const loadDir = async (path?: string): Promise<void> => {
    try {
      const res = await ctrl.api.browseDirectories(path);

      currentPath = res.path;
      parentPath = res.parent;
      directories = res.directories;
      browsing = true;
      errorText = "";
      render();
    } catch (error) {
      errorText = error instanceof Error ? error.message : String(error);
      render();
    }
  };

  render();
  ctrl.openModal(container);
  void loadDir();
}

async function openProjectSettingsDialog(projectId: string, ctrl: UiController): Promise<void> {
  const [detail, effective] = await Promise.all([
    ctrl.api.getProject(projectId),
    ctrl.api.getEffectiveSetup(projectId),
  ]);

  let configMode: ConfigMode = detail.settings.configMode;
  let reviewMdMode: ReviewMdMode = detail.settings.reviewMdMode;
  let skillsMode: SkillsMode = detail.settings.skillsMode;
  let mcpMode: McpMode = detail.settings.mcpMode;
  let platformOverride: "github" | "gitlab" | "" = detail.platformOverride ?? "";

  const container = h("div", { className: "stack" });

  const render = (currentDetail: ProjectDetail): void => {
    replaceContent(
      container,
      h(
        "div",
        { className: "split" },
        h("h2", null, `${currentDetail.name} · Effective Setup`),
        h("button", { className: "quiet compact", type: "button", on: { click: () => ctrl.closeModal() } }, "Close"),
      ),
      h("code", { className: "subtle" }, `${currentDetail.path} · remote ${currentDetail.remotePath ?? "none"}`),
      effective.problems.length > 0
        ? h("div", { className: "notice bad-box" }, effective.problems.join(" · "))
        : null,
      effective.attribution
        ? h(
            "div",
            { className: "surface pad stack tight" },
            h("span", { className: "overline" }, "Effective models & fallback provenance"),
            h(
              "div",
              { className: "mono" },
              `Reviewer: ${effective.attribution.reviewer.provider}/${effective.attribution.reviewer.model} (effort: ${effective.attribution.reviewer.effort ?? "default"}, profile: ${effective.attribution.reviewer.profile ?? "normal"}) [${effective.attribution.reviewer.origin}]`,
            ),
            h(
              "div",
              { className: "mono" },
              `Judge: ${effective.attribution.judge.provider}/${effective.attribution.judge.model} (effort: ${effective.attribution.judge.effort ?? "default"}) [${effective.attribution.judge.origin}]`,
            ),
            h(
              "div",
              { className: "mono subtle" },
              `REVIEW.md: ${effective.attribution.reviewMd.origin} · Skills: ${effective.attribution.skills.length} · MCP: ${effective.attribution.mcp.length}`,
            ),
          )
        : null,
      h(
        "div",
        { className: "fields" },
        h(
          "label",
          { className: "field" },
          "Platform override",
          h(
            "select",
            {
              on: {
                change: (event) => {
                  platformOverride = (event.target as HTMLSelectElement).value as "github" | "gitlab" | "";
                },
              },
            },
            h("option", { value: "", selected: platformOverride === "" }, `Auto (${currentDetail.platform})`),
            h("option", { value: "github", selected: platformOverride === "github" }, "GitHub"),
            h("option", { value: "gitlab", selected: platformOverride === "gitlab" }, "GitLab"),
          ),
        ),
        h(
          "label",
          { className: "field" },
          "Config (.kerpeten.yml) mode",
          h(
            "select",
            {
              on: {
                change: (event) => {
                  configMode = (event.target as HTMLSelectElement).value as ConfigMode;
                },
              },
            },
            h("option", { value: "fill", selected: configMode === "fill" }, "Fill missing with Studio default"),
            h("option", { value: "project", selected: configMode === "project" }, "Project only"),
            h("option", { value: "studio", selected: configMode === "studio" }, "Studio default only"),
          ),
        ),
        h(
          "label",
          { className: "field" },
          "REVIEW.md mode",
          h(
            "select",
            {
              on: {
                change: (event) => {
                  reviewMdMode = (event.target as HTMLSelectElement).value as ReviewMdMode;
                },
              },
            },
            h("option", { value: "fallback", selected: reviewMdMode === "fallback" }, "Fallback to Studio if missing"),
            h("option", { value: "project", selected: reviewMdMode === "project" }, "Project only"),
            h("option", { value: "studio", selected: reviewMdMode === "studio" }, "Studio only"),
            h("option", { value: "append", selected: reviewMdMode === "append" }, "Append Studio to project"),
          ),
        ),
        h(
          "label",
          { className: "field" },
          "Skills mode",
          h(
            "select",
            {
              on: {
                change: (event) => {
                  skillsMode = (event.target as HTMLSelectElement).value as SkillsMode;
                },
              },
            },
            h("option", { value: "fallback", selected: skillsMode === "fallback" }, "Fallback to Studio if missing"),
            h("option", { value: "project", selected: skillsMode === "project" }, "Project only"),
            h("option", { value: "merge", selected: skillsMode === "merge" }, "Merge project + Studio"),
          ),
        ),
        h(
          "label",
          { className: "field" },
          "MCP servers mode",
          h(
            "select",
            {
              on: {
                change: (event) => {
                  mcpMode = (event.target as HTMLSelectElement).value as McpMode;
                },
              },
            },
            h("option", { value: "fallback", selected: mcpMode === "fallback" }, "Fallback to Studio if missing"),
            h("option", { value: "project", selected: mcpMode === "project" }, "Project only"),
            h("option", { value: "merge", selected: mcpMode === "merge" }, "Merge project + Studio"),
          ),
        ),
      ),
      effective.untrustedEndpoints.length > 0
        ? h(
            "div",
            { className: "notice warn-box stack tight" },
            h("strong", null, "Untrusted endpoints declared by this repository"),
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
                        await ctrl.api.trustEndpoint(projectId, ep.variable, ep.url);
                        ctrl.store.notify("Endpoint trusted for this project");
                        void openProjectSettingsDialog(projectId, ctrl);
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
        { className: "row split" },
        h("button", { type: "button", on: { click: () => ctrl.closeModal() } }, "Cancel"),
        h(
          "button",
          {
            className: "primary",
            type: "button",
            on: {
              click: async () => {
                await ctrl.api.patchProject(projectId, {
                  platformOverride: platformOverride === "" ? null : platformOverride,
                });
                await ctrl.api.saveProjectSettings(projectId, {
                  configMode,
                  configOverrideYaml: currentDetail.settings.configOverrideYaml,
                  reviewMdMode,
                  skillsMode,
                  mcpMode,
                });
                await ctrl.refreshProjects();
                ctrl.closeModal();
                ctrl.store.notify("Project settings saved");
              },
            },
          },
          "Save project setup",
        ),
      ),
    );
  };

  render(detail);
  ctrl.openModal(container);
}
