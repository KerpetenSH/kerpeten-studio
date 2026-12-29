import type { ReviewRunDetail, RunFindingRecord } from "../../shared/types/api.ts";
import { h, relativeTime, renderMarkdown, replaceContent } from "../core/dom.ts";
import type { AppState } from "../core/store.ts";
import type { UiController } from "./types.ts";

let findingFilter: "all" | "inline" | "summary" | "stored" | "extra" = "all";
let generalDraft = "";
let generalPreview = false;
let focusedIndex = 0;

function dismissedKey(runId: string): string {
  return `kerpeten-studio-dismissed:${runId}`;
}

function getDismissedSet(runId: string): Set<string> {
  try {
    const raw = localStorage.getItem(dismissedKey(runId));

    if (!raw) return new Set();

    return new Set(JSON.parse(raw) as string[]);
  } catch {
    return new Set();
  }
}

function toggleDismissed(runId: string, findingId: string): void {
  const set = getDismissedSet(runId);

  if (set.has(findingId)) set.delete(findingId);
  else set.add(findingId);

  localStorage.setItem(dismissedKey(runId), JSON.stringify([...set]));
}

export function moveFindingFocus(delta: number, state: AppState, ctrl: UiController): void {
  const count = state.activeRunDetail?.findings.length ?? 0;

  if (count === 0) return;

  focusedIndex = (focusedIndex + delta + count) % count;
  ctrl.store.update({});
  document.querySelector(".finding.focused")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

export function renderResultView(state: AppState, ctrl: UiController): HTMLElement {
  const run = state.activeRunDetail;
  const page = h("div", { className: "page" });

  if (run === null) {
    page.appendChild(
      h(
        "div",
        { className: "surface empty" },
        h("h3", null, "Loading review result..."),
      ),
    );

    return page;
  }

  const isRunning = run.state === "queued" || run.state === "preparing" || run.state === "running";
  const dismissed = getDismissedSet(run.id);

  page.appendChild(
    h(
      "div",
      { className: "hero" },
      h(
        "div",
        null,
        h(
          "div",
          { className: "overline slashes" },
          `Dry Run · ${run.state.toUpperCase()}${run.phase && isRunning ? ` (${run.phase})` : ""}`,
        ),
        h("h1", null, `#${run.mrNumber} ${run.mrTitle}`),
        h(
          "div",
          { className: "row meta wrap mono" },
          h("span", null, `head ${run.headSha.slice(0, 12)}`),
          h("span", null, `base ${run.baseSha.slice(0, 12)}`),
          h("span", null, run.fullReview ? "scope: full" : "scope: incremental"),
          h("span", null, `kerpeten ${run.kerpetenVersion}`),
        ),
      ),
      h(
        "div",
        { className: "actions" },
        isRunning
          ? h(
              "button",
              {
                className: "danger",
                type: "button",
                on: {
                  click: async () => {
                    await ctrl.api.cancelRun(run.id);
                    ctrl.store.notify("Cancellation requested");
                  },
                },
              },
              "Cancel run",
            )
          : h(
              "button",
              {
                type: "button",
                on: { click: () => void openLogsDialog(run, state, ctrl) },
              },
              "View logs",
            ),
        h(
          "button",
          {
            type: "button",
            on: { click: () => void ctrl.openMergeRequest(run.projectId, run.mrNumber, "changes") },
          },
          "View changes",
        ),
        h(
          "button",
          {
            type: "button",
            on: { click: () => ctrl.navigate("runs") },
          },
          "All runs",
        ),
      ),
    ),
  );

  page.appendChild(renderAttributionStrip(run));

  if (run.state === "failed" && run.failureMessage) {
    page.appendChild(h("div", { className: "notice bad-box group" }, run.failureMessage));
  } else if (run.state === "partial") {
    page.appendChild(
      h(
        "div",
        { className: "notice warn-box group" },
        "Partial review: some files or extra reviews were not fully covered. Inspect the coverage panel on the right.",
      ),
    );
  }

  if (isRunning) {
    page.appendChild(
      h(
        "section",
        { className: "surface pad stack" },
        h("h2", null, `Running Kerpeten review (${run.phase ?? run.state})...`),
        h(
          "pre",
          { className: "log" },
          state.activeRunLogs.length === 0
            ? "Waiting for Kerpeten output..."
            : state.activeRunLogs.map((line) => `[${line.kind}] ${line.text}`).join("\n"),
        ),
      ),
    );

    return page;
  }

  const workspace = h("div", { className: "workspace" });
  const leftCol = h("div", { className: "stack" });

  const counts = {
    all: run.findings.length,
    inline: run.findings.filter((f) => f.action === "inline").length,
    summary: run.findings.filter((f) => f.action === "summary").length,
    stored: run.findings.filter((f) => f.action === "stored" || f.action === "suppressed_known").length,
    extra: run.findings.filter((f) => f.extraReview !== null).length,
  };

  const tabBtn = (id: typeof findingFilter, label: string, count: number) =>
    h(
      "button",
      {
        type: "button",
        attrs: { "aria-pressed": findingFilter === id ? "true" : "false" },
        on: {
          click: () => {
            findingFilter = id;
            ctrl.store.update({});
          },
        },
      },
      label,
      h("code", null, String(count)),
    );

  leftCol.appendChild(
    h(
      "div",
      { className: "tabs" },
      tabBtn("all", "All findings", counts.all),
      tabBtn("inline", "Planned inline", counts.inline),
      tabBtn("summary", "Summary", counts.summary),
      tabBtn("stored", "Stored", counts.stored),
      tabBtn("extra", "Extra reviews", counts.extra),
    ),
  );

  const visible = run.findings.filter((finding) => {
    if (findingFilter === "inline") return finding.action === "inline";

    if (findingFilter === "summary") return finding.action === "summary";

    if (findingFilter === "stored") return finding.action === "stored" || finding.action === "suppressed_known";

    if (findingFilter === "extra") return finding.extraReview !== null;

    return true;
  });

  if (visible.length === 0) {
    leftCol.appendChild(
      h(
        "div",
        { className: "surface empty" },
        h("h3", null, run.findings.length === 0 ? "Clean review — zero findings" : "No findings in this tab"),
        h("p", { className: "muted" }, "You can still post a general MR comment from the right inspector."),
      ),
    );
  } else {
    visible.forEach((finding, idx) => {
      leftCol.appendChild(renderFindingCard(run, finding, dismissed.has(finding.id), idx === focusedIndex, ctrl));
    });
  }

  workspace.appendChild(leftCol);
  workspace.appendChild(renderInspector(run, state, ctrl));
  page.appendChild(workspace);

  return page;
}

function renderAttributionStrip(run: ReviewRunDetail): HTMLElement {
  const attr = run.attribution;
  const reviewerModel = attr?.reviewer.model ?? run.reviewerModel ?? "Unavailable";
  const reviewerProvider = attr?.reviewer.provider ?? run.reviewerProvider ?? "—";
  const reviewerEffort = attr?.reviewer.effort ?? run.reviewerEffort ?? "provider default";
  const reviewerProfile = attr?.reviewer.profile ?? run.reviewerProfile ?? "normal";
  const reviewerOrigin = attr?.reviewer.origin ?? "project";

  const judgeModel = attr?.judge.model ?? run.judgeModel ?? "Unavailable";
  const judgeProvider = attr?.judge.provider ?? run.judgeProvider ?? "—";
  const judgeEffort = attr?.judge.effort ?? run.judgeEffort ?? "provider default";
  const judgeOrigin = attr?.judge.origin ?? "project";

  const configOrigins = attr ? Object.values(attr.configKeys) : [];
  const configBadge = configOrigins.includes("studio") && configOrigins.includes("project")
    ? "Merged"
    : configOrigins.includes("studio")
      ? "Studio default"
      : "Project .kerpeten.yml";

  return h(
    "section",
    { className: "surface strip" },
    h(
      "div",
      null,
      h("span", { className: "overline" }, "Reviewer", h("span", { className: `tag ${reviewerOrigin === "studio" ? "orange" : "ok"}` }, reviewerOrigin)),
      h("b", null, reviewerModel),
      h("code", null, `${reviewerProvider} · effort: ${reviewerEffort} · profile: ${reviewerProfile}`),
    ),
    h(
      "div",
      null,
      h("span", { className: "overline" }, "Judge", h("span", { className: `tag ${judgeOrigin === "studio" ? "orange" : "ok"}` }, judgeOrigin)),
      h("b", null, judgeModel),
      h("code", null, `${judgeProvider} · effort: ${judgeEffort}`),
    ),
    h(
      "div",
      null,
      h("span", { className: "overline" }, "Effective Setup"),
      h("b", null, configBadge),
      h(
        "code",
        null,
        `REVIEW.md: ${attr?.reviewMd.origin ?? "none"} · Skills: ${attr?.skills.length ?? 0} · MCP: ${attr?.mcp.length ?? 0}`,
      ),
    ),
  );
}

function renderFindingCard(
  run: ReviewRunDetail,
  finding: RunFindingRecord,
  isDismissed: boolean,
  isFocused: boolean,
  ctrl: UiController,
): HTMLElement {
  const card = h("article", { className: `surface finding${isFocused ? " focused" : ""}` });

  if (isDismissed) {
    card.appendChild(
      h(
        "div",
        { className: "pad split" },
        h("span", { className: "muted" }, `Dismissed locally: ${finding.title} (${finding.file}:${finding.startLine})`),
        h(
          "button",
          {
            className: "compact",
            type: "button",
            on: {
              click: () => {
                toggleDismissed(run.id, finding.id);
                ctrl.store.update({});
              },
            },
          },
          "Restore",
        ),
      ),
    );

    return card;
  }

  const verdictCls =
    finding.verdict === "verified" || finding.verdict === "valid"
      ? "tag ok"
      : finding.verdict === "refuted" || finding.verdict === "not_valid"
        ? "tag bad"
        : "tag warn";

  const bodyText = typeof finding.finding.body === "string" ? finding.finding.body : "";
  const fixText = typeof finding.finding.fix === "string" ? finding.finding.fix : "";
  const rationaleText = typeof finding.finding.rationale === "string" ? finding.finding.rationale : "";
  const evidenceText = typeof finding.finding.evidence === "string" ? finding.finding.evidence : "";
  const auditReason = typeof finding.finding.audit_reason === "string" ? finding.finding.audit_reason : null;

  const pad = h(
    "div",
    { className: "pad" },
    h(
      "div",
      { className: "row tight wrap" },
      h("span", { className: "tag orange" }, finding.extraReview ?? finding.priority ?? finding.category),
      finding.verdict ? h("span", { className: verdictCls }, finding.verdict) : null,
      h("span", { className: "tag" }, finding.action),
      auditReason ? h("span", { className: "tag warn" }, `audit: ${auditReason}`) : null,
      finding.citesStudioRules ? h("span", { className: "tag warn" }, "from Studio REVIEW.md") : null,
      h(
        "span",
        { className: "score" },
        finding.score !== null ? [h("b", null, String(finding.score)), "/ 100"] : h("span", { className: "tag" }, "Unscored"),
      ),
    ),
    h("h2", null, finding.title),
    bodyText ? h("p", { className: "bodycopy" }, bodyText) : null,
    h(
      "div",
      { className: "snippet" },
      h(
        "div",
        { className: "file mono" },
        h("span", null, `${finding.file}:${finding.startLine}${finding.endLine !== finding.startLine ? `-${finding.endLine}` : ""}`),
        !finding.commentable ? h("span", { className: "tag warn" }, "outside diff hunk") : null,
      ),
      finding.snippet
        ? h(
            "pre",
            null,
            finding.snippet.lines.map((line) => {
              const inFinding = line.number >= finding.startLine && line.number <= finding.endLine;
              const cls = `line${line.change === "added" ? " add" : ""}${inFinding ? " mark" : ""}`;

              return h("span", { className: cls }, h("i", null, String(line.number)), line.change === "added" ? "+ " : "  ", line.text);
            }),
          )
        : null,
    ),
    fixText ? h("div", { className: "fix" }, h("strong", null, "Fix:"), h("span", null, fixText)) : null,
    rationaleText || evidenceText
      ? h(
          "details",
          null,
          h("summary", null, "Judge rationale & evidence"),
          rationaleText ? h("p", null, rationaleText) : null,
          evidenceText ? h("p", { className: "mono" }, evidenceText) : null,
        )
      : null,
  );

  card.appendChild(pad);

  const foot = h("div", { className: "foot" });

  if (finding.posted && finding.posted.state === "posted") {
    foot.appendChild(
      h(
        "span",
        { className: "tag ok" },
        `Posted ✓ ${finding.posted.ref ?? ""}`,
      ),
    );

    if (finding.posted.url) {
      foot.appendChild(
        h(
          "button",
          {
            className: "compact",
            type: "button",
            on: { click: () => void ctrl.api.openExternal(run.projectId, finding.posted!.url!) },
          },
          "Open on forge",
        ),
      );
    }
  } else if (finding.posted && finding.posted.state === "unknown") {
    foot.appendChild(h("span", { className: "tag warn" }, "Delivery unknown"));
    foot.appendChild(
      h(
        "button",
        {
          className: "compact",
          type: "button",
          on: {
            click: async () => {
              await ctrl.api.reconcileComment(finding.posted!.id);
              await ctrl.openRun(run.id);
              ctrl.store.notify("Reconciled with remote comments");
            },
          },
        },
        "Reconcile",
      ),
    );
  } else {
    const sendBtn = h(
      "button",
      {
        className: "primary compact",
        type: "button",
        disabled: run.failureReason === "attribution_mismatch",
        on: {
          click: async () => {
            sendBtn.disabled = true;

            try {
              await ctrl.api.postFindingComment(finding.id, {
                requestId: crypto.randomUUID(),
                mode: "as_is",
              });
              await ctrl.openRun(run.id);
              ctrl.store.notify("Comment posted to MR");
            } catch (error) {
              ctrl.store.notify(error instanceof Error ? error.message : String(error));
              sendBtn.disabled = false;
            }
          },
        },
      },
      finding.action === "inline" && finding.commentable ? "Send comment" : "Send as general comment",
    );

    foot.appendChild(sendBtn);
    foot.appendChild(
      h(
        "button",
        {
          className: "compact",
          type: "button",
          disabled: run.failureReason === "attribution_mismatch",
          on: { click: () => void openCustomizeCommentDialog(run, finding, ctrl) },
        },
        "Customize & send",
      ),
    );
  }

  foot.appendChild(
    h(
      "button",
      {
        className: "quiet compact",
        type: "button",
        on: {
          click: () => {
            toggleDismissed(run.id, finding.id);
            ctrl.store.update({});
          },
        },
      },
      "Dismiss",
    ),
  );

  card.appendChild(foot);

  return card;
}

function renderInspector(run: ReviewRunDetail, state: AppState, ctrl: UiController): HTMLElement {
  const inspector = h("aside", { className: "inspector stack", attrs: { style: "position:static;height:auto;border:0;padding:0;background:transparent" } });
  const raw = run.reviewJson;
  const parts = Array.isArray(raw?.parts) ? (raw.parts as Record<string, unknown>[]) : [];
  const skipped = Array.isArray(raw?.skipped_files) ? (raw.skipped_files as Record<string, unknown>[]) : [];

  const totalIn = run.inputTokens ?? 0;
  const totalOut = run.outputTokens ?? 0;

  inspector.appendChild(
    h(
      "section",
      { className: "surface pad stack" },
      h("h3", null, "Coverage & Usage"),
      h(
        "div",
        { className: "stat" },
        `Parts reviewed: `,
        h("b", null, String(parts.length)),
        ` · Skipped files: `,
        h("b", null, String(skipped.length)),
      ),
      run.usage.length > 0
        ? h(
            "table",
            null,
            h("thead", null, h("tr", null, h("th", null, "Stage"), h("th", null, "In"), h("th", null, "Out"))),
            h(
              "tbody",
              null,
              run.usage.map((u) =>
                h(
                  "tr",
                  null,
                  h("td", null, String(u.role ?? u.stage ?? u.model ?? "stage")),
                  h("td", null, String(u.input_tokens ?? 0)),
                  h("td", null, String(u.output_tokens ?? 0)),
                ),
              ),
            ),
            h(
              "tfoot",
              null,
              h("tr", null, h("td", null, "Total"), h("td", null, String(totalIn)), h("td", null, String(totalOut))),
            ),
          )
        : h("span", { className: "subtle mono" }, "No token usage reported"),
    ),
  );

  const generalTextarea = h("textarea", {
    id: "general-comment-box",
    placeholder: "Write a general MR comment...",
    value: generalDraft,
    on: {
      input: (event) => {
        generalDraft = (event.target as HTMLTextAreaElement).value;
      },
      keydown: (event) => {
        const ke = event as KeyboardEvent;

        if ((ke.ctrlKey || ke.metaKey) && ke.key === "Enter") {
          ke.preventDefault();
          void submitGeneralComment(run, ctrl);
        }
      },
    },
  });

  inspector.appendChild(
    h(
      "section",
      { className: "surface pad stack" },
      h(
        "div",
        { className: "split" },
        h("h3", null, "General MR comment"),
        h(
          "button",
          {
            className: "quiet compact",
            type: "button",
            on: {
              click: () => {
                generalPreview = !generalPreview;
                ctrl.store.update({});
              },
            },
          },
          generalPreview ? "Write" : "Preview",
        ),
      ),
      generalPreview
        ? h("div", { className: "render surface pad" }, renderMarkdown(generalDraft))
        : generalTextarea,
      h(
        "div",
        { className: "row split wrap" },
        run.summaryBodyWithoutMarker
          ? h(
              "button",
              {
                className: "compact",
                type: "button",
                on: {
                  click: () => {
                    const addition = run.summaryBodyWithoutMarker ?? "";

                    generalDraft = generalDraft.trim() ? `${generalDraft.trimEnd()}\n\n${addition}` : addition;
                    generalPreview = false;
                    ctrl.store.update({});
                  },
                },
              },
              "Insert Kerpeten summary",
            )
          : h("span"),
        h(
          "button",
          {
            className: "primary compact",
            type: "button",
            on: { click: () => void submitGeneralComment(run, ctrl) },
          },
          "Post general comment",
        ),
      ),
    ),
  );

  const sameDiscussion = state.discussionsKey === `${run.projectId}:${run.mrNumber}`;
  const threads = sameDiscussion ? state.discussions : [];

  inspector.appendChild(
    h(
      "section",
      { className: "surface pad stack" },
      h(
        "div",
        { className: "split" },
        h("h3", null, `MR Discussion (${threads.length})`),
        h(
          "button",
          {
            className: "compact",
            type: "button",
            on: { click: () => void ctrl.refreshDiscussions(run.projectId, run.mrNumber, true) },
          },
          "Refresh",
        ),
      ),
      sameDiscussion && state.discussionsProblem !== null
        ? h("div", { className: "notice bad-box" }, `Could not load discussion: ${state.discussionsProblem}`)
        : null,
      threads.length === 0
        ? h("span", { className: "muted" }, "No existing comments loaded yet.")
        : threads.slice(0, 12).map((thread) =>
            h(
              "div",
              { className: "thread stack tight" },
              h(
                "div",
                { className: "row tight split" },
                h("strong", null, thread.notes[0]?.author ?? "user"),
                h("span", { className: "subtle mono" }, relativeTime(thread.notes[0]?.createdAt ?? null)),
              ),
              thread.file ? h("code", { className: "subtle" }, `${thread.file}:${thread.startLine ?? ""}`) : null,
              h("div", { className: "render" }, renderMarkdown(thread.notes[0]?.body ?? "")),
            ),
          ),
    ),
  );

  return inspector;
}

async function submitGeneralComment(run: ReviewRunDetail, ctrl: UiController): Promise<void> {
  if (generalDraft.trim() === "") {
    ctrl.store.notify("Write a comment first");

    return;
  }

  try {
    await ctrl.api.postGeneralComment(run.projectId, run.mrNumber, {
      requestId: crypto.randomUUID(),
      body: generalDraft.trim(),
      runId: run.id,
    });
    generalDraft = "";
    generalPreview = false;
    await ctrl.refreshDiscussions(run.projectId, run.mrNumber, true);
    ctrl.store.update({});
    ctrl.store.notify("General comment posted to MR");
  } catch (error) {
    ctrl.store.notify(error instanceof Error ? error.message : String(error));
  }
}

async function openCustomizeCommentDialog(
  run: ReviewRunDetail,
  finding: RunFindingRecord,
  ctrl: UiController,
): Promise<void> {
  const draft = await ctrl.api.getFindingDraft(finding.id);
  let text = draft.body;
  let customMode = false;
  let keepMarker = true;
  let asGeneral = !draft.commentable;
  let preview = false;
  let submitting = false;
  let errorText = "";

  const container = h("div", { className: "stack" });

  const render = (): void => {
    const textarea = h("textarea", {
      rows: 10,
      value: text,
      placeholder: "Write your own comment for this finding...",
      on: {
        input: (event) => {
          text = (event.target as HTMLTextAreaElement).value;
        },
        keydown: (event) => {
          const ke = event as KeyboardEvent;

          if ((ke.ctrlKey || ke.metaKey) && ke.key === "Enter") {
            ke.preventDefault();
            void submit();
          }
        },
      },
    });

    replaceContent(
      container,
      h(
        "div",
        { className: "split" },
        h("h2", null, "Customize & send comment"),
        h("button", { className: "quiet compact", type: "button", on: { click: () => ctrl.closeModal() } }, "Close"),
      ),
      h(
        "div",
        { className: "row tight wrap mono subtle" },
        h("span", null, `MR #${run.mrNumber}`),
        h("span", null, `${finding.file}:${finding.startLine}-${finding.endLine}`),
      ),
      draft.hints.length > 0 ? h("div", { className: "notice warn-box" }, draft.hints.join(" ")) : null,
      h(
        "div",
        { className: "row split wrap" },
        h(
          "div",
          { className: "row tight" },
          h(
            "button",
            {
              className: "compact",
              type: "button",
              on: {
                click: () => {
                  preview = !preview;
                  render();
                },
              },
            },
            preview ? "Write" : "Preview",
          ),
          h(
            "button",
            {
              className: "compact",
              type: "button",
              on: {
                click: () => {
                  text = "";
                  customMode = true;
                  preview = false;
                  render();
                },
              },
            },
            "Clear & write my own",
          ),
          h(
            "button",
            {
              className: "compact quiet",
              type: "button",
              on: {
                click: () => {
                  text = draft.body;
                  customMode = false;
                  preview = false;
                  render();
                },
              },
            },
            "Reset to finding",
          ),
        ),
      ),
      preview ? h("div", { className: "surface pad render" }, renderMarkdown(text)) : textarea,
      h(
        "div",
        { className: "row wrap" },
        h(
          "label",
          { className: "check" },
          h("input", {
            type: "checkbox",
            checked: keepMarker,
            on: {
              change: (event) => {
                keepMarker = (event.target as HTMLInputElement).checked;
              },
            },
          }),
          "Keep Kerpeten marker (prevents duplicate comments on future runs)",
        ),
        h(
          "label",
          { className: "check" },
          h("input", {
            type: "checkbox",
            checked: asGeneral,
            on: {
              change: (event) => {
                asGeneral = (event.target as HTMLInputElement).checked;
              },
            },
          }),
          "Post as general MR comment",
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
            disabled: submitting,
            on: { click: () => void submit() },
          },
          submitting ? "Posting..." : "Post comment",
        ),
      ),
    );
  };

  const submit = async (): Promise<void> => {
    if (text.trim() === "") {
      errorText = "Comment text cannot be empty";
      render();

      return;
    }

    submitting = true;
    errorText = "";
    render();

    try {
      await ctrl.api.postFindingComment(finding.id, {
        requestId: crypto.randomUUID(),
        mode: customMode ? "custom" : "edited",
        body: text,
        keepMarker,
        asGeneral,
      });
      await ctrl.openRun(run.id);
      ctrl.closeModal();
      ctrl.store.notify("Custom comment posted to MR");
    } catch (error) {
      submitting = false;
      errorText = error instanceof Error ? error.message : String(error);
      render();
    }
  };

  render();
  ctrl.openModal(container);
}

async function openLogsDialog(run: ReviewRunDetail, state: AppState, ctrl: UiController): Promise<void> {
  const logs = state.activeRunLogs.length > 0 ? state.activeRunLogs : await ctrl.api.getRunLogs(run.id);
  const logText = logs.map((line) => `${line.at} [${line.kind}] ${line.text}`).join("\n");

  ctrl.openModal(
    h(
      "div",
      { className: "stack" },
      h(
        "div",
        { className: "split" },
        h("h2", null, `Run logs · #${run.mrNumber}`),
        h("button", { className: "quiet compact", type: "button", on: { click: () => ctrl.closeModal() } }, "Close"),
      ),
      h("pre", { className: "log" }, logText || "No logs recorded"),
    ),
  );
}
