import type { DiscussionThread, MrCommit, MrHistory, ReviewRunSummary } from "../../shared/types/api.ts";
import { h, relativeTime, replaceContent } from "../core/dom.ts";
import type { AppState } from "../core/store.ts";
import { visibleText } from "./diffText.ts";
import type { UiController } from "./types.ts";

const summary = /<!-- kerpeten:summary v1 head=([a-f0-9]{40}) -->\s*$/i;

export function discussionBody(text: string): string {
  return text.replace(summary, "").trimEnd();
}

export function lastReview(history: MrHistory, threads: readonly DiscussionThread[], runs: readonly ReviewRunSummary[]) {
  let latest = history.review ? { ...history.review, source: "Studio" } : null;

  for (const run of runs) {
    const date = run.finishedAt ?? run.createdAt;

    if (run.state === "succeeded" && (!latest || Date.parse(date) > Date.parse(latest.date))) {
      latest = { sha: run.headSha, date, source: "Studio" };
    }
  }

  for (const thread of threads) {
    for (const note of thread.notes) {
      const sha = note.body.match(summary)?.[1];
      const date = note.createdAt;

      if (sha && date && note.kind === "general" && (!latest || Date.parse(date) > Date.parse(latest.date))) {
        latest = { sha, date, source: "Kerpeten summary" };
      }
    }
  }

  return latest;
}

export function sinceReview(commits: readonly MrCommit[], sha: string): MrCommit[] | null {
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));

  if (!bySha.has(sha)) return null;

  const seen = new Set<string>();
  const stack = [sha];

  while (stack.length) {
    const current = stack.pop()!;
    const commit = bySha.get(current);

    if (!commit || seen.has(current)) continue;
    seen.add(current);
    stack.push(...commit.parents);
  }

  return commits.filter((commit) => !seen.has(commit.sha));
}

export class CommitPane {
  public readonly element = h("section", { className: "stack commits" });
  private history: MrHistory | null = null;
  private error = "";
  private loading = false;
  private since = false;
  private head = "";
  private sequence = 0;

  public constructor(private readonly ctrl: UiController, private readonly project: string, private readonly number: number) {}

  public get count(): string {
    return this.history ? String(this.history.commits.length) : "";
  }

  public reset(): void {
    this.sequence++;
    this.history = null;
    this.error = "";
    this.loading = false;
  }

  public render(state: AppState, head: string, runs: readonly ReviewRunSummary[]): void {
    this.element.hidden = state.mrTab !== "commits";
    if (head !== this.head) {
      this.head = head;
      this.reset();
    }
    if (this.element.hidden) return;

    if (!this.history) {
      if (this.error) {
        replaceContent(this.element, h("div", { className: "notice bad-box split" }, this.error,
          h("button", { type: "button", on: { click: () => void this.load() } }, "Retry")));
      } else if (!this.loading) void this.load();
      return;
    }

    const mine = state.discussionsKey === `${this.project}:${this.number}`;
    const review = lastReview(this.history, mine ? state.discussions : [], runs);
    const commits = this.history.commits;
    const mismatch = head && commits.length > 0 && commits.at(-1)?.sha !== head;
    const after = review && !mismatch ? sinceReview(commits, review.sha) : null;
    const filtered = this.since && after !== null;
    const shown = filtered ? after : commits;
    const toggle = (since: boolean, text: string) => h("button", {
      type: "button", disabled: since && after === null,
      attrs: { "aria-pressed": String(since === filtered) },
      on: { click: () => { this.since = since; this.ctrl.store.update({}); } },
    }, text);
    const message = mismatch ? "Commit history differs from the open MR. Refresh to compare."
      : review ? `${review.source} · ${review.sha.slice(0, 10)} · ${relativeTime(review.date)}${after ? "" : " · Reviewed commit is no longer in this MR"}`
      : !mine || state.discussionsLoading ? "Checking for review summaries…" : "No Kerpeten review found";

    replaceContent(this.element,
      h("div", { className: "split wrap" },
        h("div", { className: "layout-buttons" }, toggle(false, `All commits · ${commits.length}`),
          toggle(true, `Since last review${after ? " · " + after.length : ""}`)),
        h("span", { className: "muted mono" }, message)),
      mine && state.discussionsProblem ? h("div", { className: "notice warn-box" },
        "Discussion unavailable. Only local reviews could be checked.") : null,
      shown.length === 0 ? h("div", { className: "surface empty" }, filtered ? "No commits since the last review" : "No commits found")
        : h("div", { className: "surface" }, shown.map((commit) =>
          this.row(commit, commit.sha === review?.sha, commit.sha === head))),
    );
  }

  private async load(): Promise<void> {
    const sequence = ++this.sequence;

    this.loading = true;
    this.error = "";
    replaceContent(this.element, h("div", { className: "muted" }, "Loading commits…"));
    try {
      const history = await this.ctrl.api.getCommits(this.project, this.number);

      if (sequence === this.sequence) this.history = history;
    } catch (error) {
      if (sequence === this.sequence) this.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (sequence === this.sequence) {
        this.loading = false;
        this.ctrl.store.update({});
      }
    }
  }

  private row(commit: MrCommit, reviewed: boolean, head: boolean): HTMLElement {
    const [subject, ...details] = visibleText(commit.message).split("\n");
    const body = details.join("\n").trim();

    return h("article", { className: "commit-row row wrap" },
      h("div", { className: "grow stack tight" },
        body ? h("details", null, h("summary", null, subject), h("div", { className: "commit-message" }, body))
          : h("strong", null, subject),
        h("div", { className: "row wrap muted" }, visibleText(commit.author),
          h("time", { title: new Date(commit.date).toLocaleString() }, relativeTime(commit.date)),
          reviewed ? h("span", { className: "tag ok" }, "Last review") : null,
          head ? h("span", { className: "tag orange" }, "HEAD") : null)),
      h("button", { type: "button", className: "mono", title: `Open commit ${commit.sha}`,
        on: { click: () => void this.ctrl.api.openExternal(this.project, commit.url)
          .catch((error) => this.ctrl.store.notify(String(error))) } }, commit.sha.slice(0, 10), " ↗"),
    );
  }
}
