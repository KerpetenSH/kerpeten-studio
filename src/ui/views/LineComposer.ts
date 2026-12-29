import type { PostedComment } from "../../shared/types/api.ts";
import { ApiFailure } from "../core/api.ts";
import { h, replaceContent } from "../core/dom.ts";
import { visibleText } from "./diffText.ts";
import type { UiController } from "./types.ts";

export interface LineAnchor {
  readonly projectId: string;
  readonly mrNumber: number;
  readonly headSha: string;
  readonly file: string;
  readonly line: number | null;
}

export interface LineCommentDraft {
  body: string;
  from: string;
  to: string;
  requestId: string;
  posting: boolean;
  unknownId: string | null;
  problem: string | null;
  offer: "refresh" | "general" | null;
  redraw: (() => void) | null;
  close: (() => void) | null;
}

export interface LineComposerHandlers {
  onClose(): void;
  onMoveToGeneral(reference: string, text: string): void;
}

const drafts = new Map<string, LineCommentDraft>();

function draftKey(anchor: LineAnchor): string {
  return JSON.stringify([anchor.projectId, anchor.mrNumber, anchor.headSha, anchor.file, anchor.line]);
}

function draftFor(anchor: LineAnchor): LineCommentDraft {
  const key = draftKey(anchor);
  const existing = drafts.get(key);

  if (existing !== undefined) return existing;

  const line = anchor.line === null ? "" : String(anchor.line);
  const draft: LineCommentDraft = {
    body: "",
    from: line,
    to: line,
    requestId: crypto.randomUUID(),
    posting: false,
    unknownId: null,
    problem: null,
    offer: null,
    redraw: null,
    close: null,
  };

  drafts.set(key, draft);

  return draft;
}

export class LineComposer {
  public readonly element: HTMLElement;

  public readonly anchor: LineAnchor;

  private readonly ctrl: UiController;

  private readonly handlers: LineComposerHandlers;

  private readonly draft: LineCommentDraft;

  private readonly textarea: HTMLTextAreaElement;

  private readonly fromInput: HTMLInputElement;

  private readonly toInput: HTMLInputElement;

  private readonly status: HTMLElement;

  public constructor(ctrl: UiController, anchor: LineAnchor, handlers: LineComposerHandlers) {
    this.ctrl = ctrl;
    this.anchor = anchor;
    this.handlers = handlers;
    this.draft = draftFor(anchor);
    this.textarea = h("textarea", {
      id: "line-composer-body",
      rows: 4,
      value: this.draft.body,
      placeholder: "Write a comment on these lines...",
      attrs: { "aria-label": "Line comment" },
      on: {
        input: () => {
          this.draft.body = this.textarea.value;
        },
      },
    });
    this.fromInput = this.lineInput("line-composer-from", this.draft.from, (value) => {
      if (this.draft.to === this.draft.from) {
        this.draft.to = value;
        this.toInput.value = value;
      }

      this.draft.from = value;
    });
    this.toInput = this.lineInput("line-composer-to", this.draft.to, (value) => {
      this.draft.to = value;
    });
    this.status = h("div", { className: "stack tight" });
    this.element = h(
      "div",
      {
        className: "composer",
        attrs: { role: "group", "aria-label": `Comment on ${anchor.file}` },
        on: {
          keydown: (event) => this.handleKey(event as KeyboardEvent),
        },
      },
      h(
        "div",
        { className: "row wrap" },
        h("code", null, visibleText(anchor.file)),
        h("label", { className: "inline" }, "From line", this.fromInput),
        h("label", { className: "inline" }, "To line", this.toInput),
      ),
      this.textarea,
      this.status,
    );
    this.draft.redraw = () => this.renderStatus();
    this.draft.close = () => this.handlers.onClose();
    this.renderStatus();
  }

  public get text(): string {
    return this.draft.body;
  }

  public focus(): void {
    if (this.draft.from === "") this.fromInput.focus({ preventScroll: true });
    else this.textarea.focus({ preventScroll: true });
  }

  public adopt(body: string, from: string, to: string, problem: string): void {
    this.draft.body = body;
    this.draft.from = from;
    this.draft.to = to;
    this.draft.problem = problem;
    this.textarea.value = body;
    this.fromInput.value = from;
    this.toInput.value = to;
    this.renderStatus();
  }

  public takeDraft(): { readonly body: string; readonly from: string; readonly to: string } {
    drafts.delete(draftKey(this.anchor));

    return { body: this.draft.body, from: this.draft.from, to: this.draft.to };
  }

  private lineInput(id: string, value: string, apply: (value: string) => void): HTMLInputElement {
    const input = h("input", {
      id,
      type: "number",
      min: 1,
      value,
      on: {
        input: () => apply(input.value),
      },
    });

    return input;
  }

  private handleKey(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.handlers.onClose();
    } else if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      void this.post();
    }
  }

  private renderStatus(): void {
    const draft = this.draft;
    const unknown = draft.unknownId !== null;

    replaceContent(
      this.status,
      unknown ? h("div", { className: "notice warn-box" }, "Delivery unknown") : null,
      draft.problem !== null ? h("div", { className: "notice bad-box", attrs: { role: "alert" } }, draft.problem) : null,
      draft.offer === "refresh"
        ? h(
            "div",
            null,
            h(
              "button",
              { className: "compact", type: "button", on: { click: () => void this.ctrl.refreshChanges(true) } },
              "Refresh changes",
            ),
          )
        : null,
      draft.offer === "general"
        ? h(
            "div",
            null,
            h(
              "button",
              { className: "compact", type: "button", on: { click: () => this.moveToGeneral() } },
              "Move to a general comment",
            ),
          )
        : null,
      h(
        "div",
        { className: "row split" },
        h("button", { className: "compact", type: "button", on: { click: () => this.handlers.onClose() } }, "Cancel"),
        h(
          "div",
          { className: "row tight" },
          unknown
            ? h(
                "button",
                {
                  className: "compact",
                  type: "button",
                  disabled: draft.posting,
                  on: { click: () => void this.reconcile() },
                },
                "Reconcile",
              )
            : null,
          h(
            "button",
            {
              className: "primary compact",
              type: "button",
              disabled: draft.posting || unknown,
              on: { click: () => void this.post() },
            },
            draft.posting ? "Posting..." : "Post",
          ),
        ),
      ),
    );
  }

  private moveToGeneral(): void {
    const lines = this.draft.from === this.draft.to ? this.draft.from : `${this.draft.from}-${this.draft.to}`;
    const text = this.draft.body;

    drafts.delete(draftKey(this.anchor));
    this.handlers.onClose();
    this.handlers.onMoveToGeneral(`${this.anchor.file}:${lines}`, text);
  }

  private async post(): Promise<void> {
    const draft = this.draft;

    if (draft.posting || draft.unknownId !== null) return;

    const body = draft.body.trim();
    const from = Number(draft.from);
    const to = draft.to === "" ? from : Number(draft.to);

    if (body === "" || !Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) {
      draft.problem = body === "" ? "Write a comment first" : "Enter line numbers, with From not after To";
      draft.offer = null;
      draft.redraw?.();

      return;
    }

    draft.posting = true;
    draft.problem = null;
    draft.offer = null;
    draft.redraw?.();

    try {
      const record = await this.ctrl.api.postLineComment(this.anchor.projectId, this.anchor.mrNumber, {
        requestId: draft.requestId,
        headSha: this.anchor.headSha,
        file: this.anchor.file,
        startLine: from,
        endLine: to,
        body,
      });

      draft.posting = false;
      this.settle(record, body, from, to);
      this.reportUnseen();
    } catch (error) {
      draft.posting = false;
      this.fail(error);
    }
  }

  private settle(record: PostedComment, body: string, from: number, to: number): void {
    const draft = this.draft;

    if (record.state === "posted") {
      if (record.body !== body || record.startLine !== from || record.endLine !== to) {
        draft.requestId = crypto.randomUUID();
        draft.problem = "An earlier attempt was already posted with other text or lines. Check Discussion before posting again.";
        void this.ctrl.refreshDiscussions(this.anchor.projectId, this.anchor.mrNumber, true);
        draft.redraw?.();

        return;
      }

      this.complete(record);
    } else if (record.state === "failed") {
      draft.requestId = crypto.randomUUID();
      draft.problem = record.error ?? "Failed to post comment";
      draft.redraw?.();
    } else {
      draft.unknownId = record.id;
      draft.problem = record.error;
      draft.redraw?.();
    }
  }

  private complete(record: PostedComment): void {
    drafts.delete(draftKey(this.anchor));
    this.draft.close?.();
    this.ctrl.store.notify(record.kind === "general" ? "GitLab stored this as a general comment" : "Line comment posted");
    void this.ctrl.refreshDiscussions(this.anchor.projectId, this.anchor.mrNumber, true);
  }

  private fail(error: unknown): void {
    const draft = this.draft;
    const message = error instanceof Error ? error.message : String(error);

    if (error instanceof ApiFailure) {
      draft.requestId = crypto.randomUUID();
      draft.problem = message;
      draft.offer = error.code === "head_moved" ? "refresh" : error.code === "not_commentable" ? "general" : null;
    } else {
      draft.problem = `Could not reach Studio: ${message}. Posting again is safe.`;
    }

    draft.redraw?.();
    this.reportUnseen();
  }

  private reportUnseen(): void {
    const problem = this.draft.problem ?? (this.draft.unknownId === null ? null : "Delivery unknown");

    if (problem === null || this.element.isConnected) return;

    this.ctrl.store.notify(`Check your line comment on ${this.anchor.file}: ${problem}`);
  }

  private async reconcile(): Promise<void> {
    const draft = this.draft;

    if (draft.unknownId === null || draft.posting) return;

    draft.posting = true;
    draft.redraw?.();

    try {
      const record = await this.ctrl.api.reconcileComment(draft.unknownId);

      draft.posting = false;

      if (record.state === "posted") {
        this.complete(record);

        return;
      }

      draft.unknownId = null;
      draft.requestId = crypto.randomUUID();
      draft.problem = record.error ?? "Not found on the platform; safe to retry";
    } catch (error) {
      draft.posting = false;
      draft.problem = error instanceof Error ? error.message : String(error);
    }

    draft.redraw?.();
  }
}
