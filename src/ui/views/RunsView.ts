import type { ReviewRunSummary } from "../../shared/types/api.ts";
import { h, relativeTime } from "../core/dom.ts";
import type { AppState } from "../core/store.ts";
import type { UiController } from "./types.ts";

const PIPELINE_STEPS = [
  { id: "fetch", label: "1. Fetch & cache" },
  { id: "config", label: "2. Config & skills" },
  { id: "reviewer", label: "3. Reviewer" },
  { id: "judge", label: "4. Judge" },
  { id: "audit", label: "5. Final audit" },
  { id: "complete", label: "6. Complete" },
];

export function renderRunsView(state: AppState, ctrl: UiController): HTMLElement {
  const page = h("div", { className: "page" });
  const activeRuns = state.runs.filter(
    (run) => run.state === "queued" || run.state === "preparing" || run.state === "running",
  );

  page.appendChild(
    h(
      "div",
      { className: "hero" },
      h(
        "div",
        null,
        h("div", { className: "overline slashes" }, "Dry-Run Execution & History"),
        h("h1", null, "Review runs"),
        h("div", { className: "row meta" }, h("span", null, `${state.runs.length} recorded run${state.runs.length === 1 ? "" : "s"}`)),
      ),
      h(
        "div",
        { className: "actions" },
        h("button", { type: "button", on: { click: () => void ctrl.refreshRuns() } }, "Refresh"),
      ),
    ),
  );

  for (const active of activeRuns) {
    page.appendChild(renderActiveRunCard(active, state, ctrl));
  }

  if (state.runs.length === 0) {
    page.appendChild(
      h(
        "div",
        { className: "surface empty" },
        h("h3", null, "No review runs yet"),
        h("p", { className: "muted" }, "Start a Kerpeten dry run from Active MRs to inspect findings and post chosen comments."),
        h("button", { className: "primary", type: "button", on: { click: () => ctrl.navigate("mrs") } }, "Open Active MRs"),
      ),
    );

    return page;
  }

  const list = h("section", { className: "surface" });

  for (const run of state.runs) {
    const stateCls =
      run.state === "succeeded"
        ? "tag ok"
        : run.state === "failed"
          ? "tag bad"
          : run.state === "running" || run.state === "preparing"
            ? "tag orange"
            : "tag warn";

    const modelsLabel =
      run.reviewerModel !== null && run.judgeModel !== null
        ? `${run.reviewerModel} / ${run.judgeModel}${run.judgeEffort ? ` (${run.judgeEffort})` : ""}`
        : "Pending setup";

    list.appendChild(
      h(
        "div",
        { className: "listrow runrow" },
        h("span", { className: stateCls }, run.state),
        h(
          "div",
          { className: "stack" },
          h(
            "button",
            {
              className: "title",
              type: "button",
              on: { click: () => void ctrl.openRun(run.id) },
            },
            `#${run.mrNumber} ${run.mrTitle}`,
          ),
          h(
            "span",
            { className: "subtle mono" },
            `${run.projectName ?? ""} · ${run.headSha.slice(0, 10)} · ${run.fullReview ? "full" : "incremental"} · ${relativeTime(run.createdAt)}`,
          ),
        ),
        h("code", { className: "subtle truncate", title: modelsLabel }, modelsLabel),
        h(
          "span",
          { className: "mono" },
          run.findingCount === null ? "—" : `${run.findingCount} finding${run.findingCount === 1 ? "" : "s"}`,
        ),
        h(
          "button",
          {
            className: "compact",
            type: "button",
            on: { click: () => void ctrl.openRun(run.id) },
          },
          "Inspect →",
        ),
      ),
    );
  }

  page.appendChild(list);

  return page;
}

function renderActiveRunCard(run: ReviewRunSummary, state: AppState, ctrl: UiController): HTMLElement {
  const phaseOrder = PIPELINE_STEPS.findIndex((s) => s.id === run.phase);
  const logs = state.activeRunId === run.id ? state.activeRunLogs : [];

  return h(
    "section",
    { className: "surface pad stack group" },
    h(
      "div",
      { className: "split wrap" },
      h(
        "div",
        { className: "stack tight" },
        h("span", { className: "overline" }, `Live Dry Run · ${run.projectName ?? ""}`),
        h("h2", null, `#${run.mrNumber} ${run.mrTitle}`),
      ),
      h(
        "div",
        { className: "row tight" },
        h("button", { className: "compact", type: "button", on: { click: () => void ctrl.openRun(run.id) } }, "Open live view"),
        h(
          "button",
          {
            className: "compact danger",
            type: "button",
            on: {
              click: async () => {
                await ctrl.api.cancelRun(run.id);
                ctrl.store.notify("Cancellation requested");
              },
            },
          },
          "Cancel run",
        ),
      ),
    ),
    h(
      "div",
      { className: "pipeline" },
      PIPELINE_STEPS.map((step, index) => {
        const cls = index < phaseOrder ? "step-pill done" : index === phaseOrder ? "step-pill active" : "step-pill";

        return h("div", { className: cls }, h("strong", null, step.label));
      }),
    ),
    logs.length > 0
      ? h("pre", { className: "log" }, logs.slice(-25).map((line) => `[${line.kind}] ${line.text}`).join("\n"))
      : null,
  );
}
