import type { DiffLine } from "../../shared/diff/UnifiedDiff.ts";
import type { ChangedFile, MergeRequestChanges } from "../../shared/types/api.ts";
import { h, replaceContent } from "../core/dom.ts";
import { visibleText } from "./diffText.ts";
import { LineComposer } from "./LineComposer.ts";
import { fileCountText, formatCount } from "./MergeRequestSizeCell.ts";
import type { UiController } from "./types.ts";
import { codeText } from "./CodeText.ts";
import { changedSpan, comparePatch, type ComparisonRow } from "./Comparison.ts";

interface FileSection {
  readonly file: ChangedFile;
  readonly item: HTMLButtonElement;
  readonly search: string;
  rows: readonly ComparisonRow[];
}

export class DiffPane {
  private static readonly CHUNK_LINES = 240;

  private readonly viewer = h("section", { className: "diffviewer" });

  private readonly body = h("div", { className: "diffscroll" });

  private readonly position = h("span", { className: "mono subtle" });

  private split = window.matchMedia("(min-width: 1240px)").matches;

  private modeChosen = false;

  private readonly viewed = new Set<string>();

  private readonly progress = h("progress", { attrs: { "aria-label": "Viewed files" } });

  private readonly remaining = h("input", { type: "checkbox", on: { change: () => this.applyFilter(this.filter) } });

  private readonly layout = h("div", { className: "layout-buttons" });

  private readonly focusButton = h("button", {
    id: "diff-focus", title: "Toggle focus (F)", type: "button", className: "compact", on: { click: () => this.toggleFocus() },
  }, "Focus");

  private visible: FileSection[] = [];

  public readonly element: HTMLElement;

  private readonly ctrl: UiController;

  private readonly onMoveToGeneral: (reference: string, text: string) => void;

  private changes: MergeRequestChanges | null = null;

  private canComment = false;

  private filter = "";

  private sections: FileSection[] = [];

  private groups: { readonly heading: HTMLElement; readonly sections: FileSection[] }[] = [];

  private focused: FileSection | null = null;

  private composer: LineComposer | null = null;

  private trigger: HTMLElement | null = null;

  private countLabel: HTMLElement | null = null;

  private noMatch: HTMLElement | null = null;

  public constructor(ctrl: UiController, onMoveToGeneral: (reference: string, text: string) => void) {
    this.ctrl = ctrl;
    this.onMoveToGeneral = onMoveToGeneral;
    this.element = h("div", { className: "stack", on: { click: (event) => this.handleClick(event) } });
    new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0 && !this.modeChosen) this.setLayout(entry.contentRect.width >= 945);
    }).observe(this.element);
  }

  public show(changes: MergeRequestChanges, canComment: boolean): void {
    const previous = this.changes;

    this.changes = changes;

    if (previous !== null && this.canComment === canComment && this.sameDiff(previous, changes)) return;

    this.canComment = canComment;
    this.viewed.clear();
    for (const path of changes.viewedFiles ?? []) this.viewed.add(path);

    const carried = this.carryComposer();

    this.build(changes);

    if (carried !== null) this.restoreComposer(carried);
  }

  public openFile(path: string): boolean {
    const section = this.sections.find((entry) => entry.file.path === path || entry.file.oldPath === path);

    if (section === undefined) return false;

    if (section.item.hidden) {
      this.remaining.checked = false;
      this.applyFilter("");
    }

    this.focusSection(section);

    return true;
  }

  public moveFocus(delta: number): void {
    const visible = this.visible;

    if (visible.length === 0) return;

    const current = this.focused === null ? -1 : visible.indexOf(this.focused);
    const next =
      current < 0 ? (delta > 0 ? 0 : visible.length - 1) : (current + delta + visible.length) % visible.length;

    this.focusSection(visible[next]!);
  }

  public closeComposer(): boolean {
    if (this.composer === null) {
      if (this.element.classList.contains("focus-mode")) this.toggleFocus();
      return false;
    }

    this.composer.element.remove();
    this.composer = null;

    if (this.trigger?.isConnected === true) this.trigger.focus({ preventScroll: true });

    this.trigger = null;

    return true;
  }

  private sameDiff(previous: MergeRequestChanges, next: MergeRequestChanges): boolean {
    if (previous.mr.headSha !== next.mr.headSha || previous.files.length !== next.files.length) return false;

    return next.files.every((file, index) => {
      const old = previous.files[index]!;

      return (
        old.path === file.path &&
        old.oldPath === file.oldPath &&
        old.status === file.status &&
        old.patch === file.patch &&
        old.omitted === file.omitted
      );
    });
  }

  private carryComposer(): { readonly file: string; readonly body: string; readonly from: string; readonly to: string } | null {
    const composer = this.composer;

    if (composer === null) return null;

    this.closeComposer();

    if (composer.text.trim() === "" || composer.anchor.headSha === this.changes?.mr.headSha) return null;

    return { file: composer.anchor.file, ...composer.takeDraft() };
  }

  private restoreComposer(carried: { readonly file: string; readonly body: string; readonly from: string; readonly to: string }): void {
    const section = this.sections.find((entry) => entry.file.path === carried.file);

    if (section === undefined || section.file.patch === null || !this.canComment) {
      queueMicrotask(() => {
        this.onMoveToGeneral(`${carried.file}:${carried.from}`, carried.body);
        this.ctrl.store.notify("The diff changed; your line comment moved to the Discussion draft");
      });

      return;
    }

    if (section.item.hidden) {
      this.remaining.checked = false;
      this.applyFilter("");
    }
    this.focusSection(section);
    this.openComposer(section, null, null);
    this.composer?.adopt(carried.body, carried.from, carried.to, "The diff changed. Check the line numbers before posting.");
  }

  private build(changes: MergeRequestChanges): void {
    const selected = this.focused?.file.path;

    if (changes.files.length === 0 && this.element.classList.contains("focus-mode")) this.toggleFocus();
    this.visible = [];
    this.sections = [];
    replaceContent(this.viewer);
    replaceContent(this.body);
    this.groups = [];
    this.focused = null;
    this.composer = null;

    if (changes.files.length === 0) {
      this.countLabel = null;
      this.noMatch = null;
      replaceContent(
        this.element,
        h(
          "div",
          { className: "surface empty" },
          h(
            "h3",
            null,
            (changes.mr.changedFiles ?? 0) > 0 ? "The platform returned no files" : "This MR has no file changes",
          ),
        ),
      );

      return;
    }

    this.updateLayout();
    this.sections = changes.files.map((file) => this.createSection(file));
    this.countLabel = h("span", { className: "subtle mono" });
    this.noMatch = h("div", { className: "empty", hidden: true }, "No matching files");
    const search = h("div", { className: "search" },
      h("input", {
        id: "changes-search", type: "search", placeholder: "Filter files…", value: this.filter,
        attrs: { "aria-label": "Filter files" },
        on: { input: (event) => this.applyFilter((event.target as HTMLInputElement).value) },
      }),
      h("kbd", null, "/"),
    );
    const step = (delta: number, title: string, label: string) => h("button", {
      type: "button", className: "compact", title, attrs: { "aria-label": title },
      on: { click: () => this.moveFocus(delta) },
    }, label);
    const size = h("select", {
      title: "Code size", attrs: { "aria-label": "Code size" },
      on: { change: () => { this.element.dataset.size = size.value; } },
    }, ["Auto", "12", "14", "16", "18", "20", "24"].map((value) =>
      h("option", { value, selected: value === this.element.dataset.size }, value === "Auto" ? "Auto size" : `${value} px`)));

    replaceContent(this.element,
      h("div", { className: "changes surface" },
        h("div", { className: "filepane" },
          h("div", { className: "filetools" },
            h("div", { className: "split" }, h("strong", null, "Changed files"), this.countLabel),
            this.progress,
            search,
            h("label", { className: "inline muted" }, this.remaining, "Hide viewed files"),
          ),
          this.buildFileList(),
        ),
        h("div", { className: "diffpane" },
          h("div", { className: "diffnav split" },
            h("div", { className: "row tight file-step" }, step(-1, "Previous file (K)", "←"),
              this.position, step(1, "Next file (J)", "→")),
            h("div", { className: "row tight" }, size, this.layout, this.focusButton),
          ),
          this.viewer, this.noMatch,
        ),
      ),
    );
    this.applyFilter(this.filter, selected);
  }

  private buildFileList(): HTMLElement {
    const byDirectory = new Map<string, FileSection[]>();

    for (const section of this.sections) {
      const slash = section.file.path.lastIndexOf("/");
      const directory = slash < 0 ? "./" : section.file.path.slice(0, slash);
      const entries = byDirectory.get(directory) ?? [];

      entries.push(section);
      byDirectory.set(directory, entries);
    }

    const children: HTMLElement[] = [];

    for (const [directory, sections] of byDirectory) {
      const heading = h("div", { className: "truncate directory", title: visibleText(directory) }, visibleText(directory));

      this.groups.push({ heading, sections });
      children.push(heading, ...sections.map((section) => section.item));
    }

    this.sections = this.groups.flatMap((group) => group.sections);

    return h("nav", { className: "filelist", attrs: { "aria-label": "Changed files" } }, children);
  }

  private createSection(file: ChangedFile): FileSection {
    const name = file.path.slice(file.path.lastIndexOf("/") + 1);
    const item = h("button", {
      className: "fileitem", type: "button", title: visibleText(file.path),
      on: { click: () => this.focusSection(section) },
    },
      h("span", { className: "file-state", title: file.status }, file.status[0]!.toUpperCase()),
      h("span", { className: "truncate grow" }, visibleText(name)),
      this.renderCounts(file),
    );
    const section: FileSection = {
      file, item, search: [file.path, file.oldPath].join("\n").toLowerCase(), rows: [],
    };

    return section;
  }

  private renderCounts(file: ChangedFile): HTMLElement | null {
    if (file.additions === null || file.deletions === null) return null;

    return h(
      "span",
      { className: "counts" },
      h("span", { className: "ok" }, `+${formatCount(file.additions)} `),
      h("span", { className: "bad" }, `−${formatCount(file.deletions)}`),
    );
  }

  private buildBody(section: FileSection, anchor?: DiffLine): void {
    const file = section.file;
    const path = file.oldPath === null ? file.path : `${file.oldPath} → ${file.path}`;
    const status = file.status === "added" ? "ok" : file.status === "deleted" ? "bad" : "info";
    const viewed = h("input", { type: "checkbox", checked: this.viewed.has(file.path),
      on: { change: () => void this.saveViewed(section, viewed) },
    });
    const header = h("div", { className: "diffhead row" },
      h("span", { className: `tag ${status}` }, file.status),
      h("strong", { className: "grow mono", title: visibleText(path) }, visibleText(path)),
      this.renderCounts(file),
      h("label", { className: "inline viewed-toggle", title: "Save locally for this revision (V)" }, viewed, "Viewed"),
      this.canComment && file.patch !== null ? h("button", {
        className: "compact", type: "button",
        on: { click: (event) => this.openComposer(section, null, event.currentTarget as HTMLElement) },
      }, "Comment…") : null,
    );

    replaceContent(this.viewer, header, this.body);
    if (file.patch === null) {
      replaceContent(this.body, this.renderOmitted(section.file));
      return;
    }

    section.rows = comparePatch(file.patch, this.split);
    const code = h("div", { className: "diffbody mono" });
    const more = h("div", { className: "difftools" });
    const back = h("div", { className: "difftools", hidden: true });
    const mr = this.changes!.mr;
    const side = (label: string, branch: string) => h("div", { className: "row" },
      h("strong", null, label), h("code", { className: "truncate", title: branch }, branch));
    const branches = h("div", { className: "diff-branches", hidden: !this.split },
      side("Before", mr.targetBranch), side("After", mr.sourceBranch));
    const stops: number[] = [];

    section.rows.forEach((row, index) => {
      if (row.change) stops.push(index);
    });

    const draw = (start: number, append = false): void => {
      if (!append) {
        if (this.composer && code.contains(this.composer.element)) this.closeComposer();
        replaceContent(code);
        back.hidden = start === 0;
        replaceContent(back, h("button", { type: "button", className: "compact",
          on: { click: () => draw(Math.max(0, start - DiffPane.CHUNK_LINES)) } }, "Show previous lines"));
      }

      const end = Math.min(section.rows.length, start + DiffPane.CHUNK_LINES);
      const fragment = document.createDocumentFragment();

      for (let index = start; index < end; index++) {
        const row = section.rows[index]!;

        if (row.header !== null) fragment.appendChild(h("div", { className: "hunkhead" }, visibleText(row.header)));
        const element = this.renderRow(row);

        element.dataset.index = String(index);
        fragment.appendChild(element);
      }

      code.appendChild(fragment);
      more.hidden = end === section.rows.length;
      replaceContent(more, h("button", { type: "button", className: "compact",
        on: { click: () => draw(end, true) } },
        `Show next ${formatCount(Math.min(DiffPane.CHUNK_LINES, section.rows.length - end))} lines`));
      if (!append) this.body.scrollTop = 0;
    };

    let lastJump: { index: number; scroll: number } | null = null;

    const jump = (delta: number): void => {
      const top = this.body.getBoundingClientRect().top;
      const rows = code.querySelectorAll<HTMLElement>("[data-index]");
      let low = 0;
      let high = rows.length;

      while (low < high) {
        const mid = (low + high) >> 1;

        if (rows[mid]!.getBoundingClientRect().bottom <= top + 1) low = mid + 1;
        else high = mid;
      }

      const current = lastJump && Math.abs(this.body.scrollTop - lastJump.scroll) < 1
        ? lastJump.index : Number(rows[low]?.dataset.index ?? 0) - (delta > 0 ? 1 : 0);
      const target = delta > 0 ? stops.find((n) => n > current) ?? stops[0]!
        : stops.findLast((n) => n < current) ?? stops.at(-1)!;
      const selector = `[data-index="${target}"]`;

      if (!code.querySelector(selector)) {
        if (this.composer) this.closeComposer();
        draw(Math.max(0, target - 5));
      }
      const line = code.querySelector<HTMLElement>(selector)!;

      this.body.scrollTop += line.getBoundingClientRect().top - top;
      code.querySelector(".jumped")?.classList.remove("jumped");
      line.classList.add("jumped");
      lastJump = { index: target, scroll: this.body.scrollTop };
    };

    if (stops.length) {
      const arrow = (delta: number, label: string, title: string) => h("button", {
        type: "button", className: "quiet compact", title, attrs: { "aria-label": title },
        on: { click: () => jump(delta) },
      }, label);

      header.insertBefore(h("div", { className: "row tight change-step" },
        arrow(-1, "↑", "Previous change"), `${stops.length} ${stops.length === 1 ? "change" : "changes"}`,
        arrow(1, "↓", "Next change")), viewed.parentElement);
    }

    replaceContent(this.viewer, header, branches, this.body);
    replaceContent(this.body, back, code, more);
    const index = anchor ? section.rows.findIndex(({ left, right }) =>
      anchor.newLine !== null ? right?.newLine === anchor.newLine : left?.oldLine === anchor.oldLine) : -1;

    draw(Math.max(0, index - 20));
    if (index > 0) {
      const element = code.querySelector<HTMLElement>(`[data-index="${index}"]`)!;

      this.body.scrollTop += element.getBoundingClientRect().top - this.body.getBoundingClientRect().top;
    }
  }

  private renderRow(row: ComparisonRow): HTMLElement {
    const { left, right } = row;

    if (!this.split) return this.renderLine((right ?? left)!, "both", null);

    return h("div", { className: "paired" },
      this.renderLine(left, "old", right), this.renderLine(right, "new", left));
  }

  private renderLine(line: DiffLine | null, side: "old" | "new" | "both", other: DiffLine | null): HTMLElement {
    if (!line) return h("span", { className: "missing-line", attrs: { "aria-hidden": "true" } });

    const sign = line.kind === "added" ? "+" : line.kind === "deleted" ? "−" : " ";
    const kind = line.kind === "added" ? " add" : line.kind === "deleted" ? " del" : "";
    const text = visibleText(line.text);
    const highlight = /\.(?:[cm]?[jt]sx?|java|kt|kts|swift|cs|cpp|c|h|rs|go|php|scala|dart)$/.test(this.focused?.file.path ?? "");
    const source = highlight ? codeText : (value: string) => value;
    const span = other && line !== other ? changedSpan(text, visibleText(other.text)) : null;
    const number = line.newLine;

    return h("div", { className: `line diff-line${kind}` },
      side === "new" ? null : h("span", { className: "gutter" }, line.oldLine ?? ""),
      side === "old" ? null : number !== null && this.canComment
        ? h("button", { className: "gutter", type: "button", title: `Comment on line ${number}`,
          attrs: { tabindex: "-1", "data-line": String(number), "aria-label": `Comment on line ${number}` },
        }, number)
        : h("span", { className: "gutter" }, number ?? ""),
      h("span", { className: "sign" }, sign),
      h("span", { className: "source" }, span ? [
        source(text.slice(0, span[0])), h("mark", null, text.slice(span[0], span[1])), source(text.slice(span[1])),
      ] : source(text)),
    );
  }

  private updateLayout(): void {
    const button = (split: boolean, label: string) => h("button", {
      className: "compact", type: "button", attrs: { "aria-pressed": String(this.split === split) },
      on: { click: () => {
        this.modeChosen = true;
        this.setLayout(split);
      } },
    }, label);

    replaceContent(this.layout, button(true, "Split"), button(false, "Unified"));
  }

  private setLayout(split: boolean): void {
    if (this.split === split) return;

    this.split = split;
    this.updateLayout();
    const section = this.focused;

    if (!section) return;

    const composer = this.composer;
    const top = this.body.getBoundingClientRect().top;
    const visible = Array.from(this.body.querySelectorAll<HTMLElement>("[data-index]"))
      .find((row) => row.getBoundingClientRect().bottom > top);
    const row = section.rows[Number(visible?.dataset.index)];

    const anchor = composer?.anchor.line == null ? null
      : section.rows.find((entry) => entry.right?.newLine === composer.anchor.line)?.right;

    this.buildBody(section, anchor ?? row?.right ?? row?.left ?? undefined);

    if (composer) {
      const button = this.body.querySelector<HTMLElement>(`[data-line="${composer.anchor.line}"]`);
      const row = button?.closest("[data-index]");

      this.trigger = button;
      if (row) row.after(composer.element);
      else this.body.prepend(composer.element);
      composer.element.scrollIntoView({ block: "nearest" });
    }
  }

  private toggleFocus(): void {
    const active = this.element.classList.toggle("focus-mode");

    this.focusButton.textContent = active ? "Exit focus" : "Focus";
    this.focusButton.setAttribute("aria-pressed", String(active));
  }

  private async saveViewed(section: FileSection, input: HTMLInputElement): Promise<void> {
    const mr = this.changes!.mr;
    const checked = input.checked;

    input.disabled = true;
    try {
      await this.ctrl.api.markViewed(mr.projectId, mr.number, mr.headSha, section.file.path, checked);
      if (!this.sections.includes(section)) return;
      const next = this.remaining.checked && checked && section === this.focused
        ? this.visible[this.visible.indexOf(section) + 1]?.file.path : undefined;
      if (checked) this.viewed.add(section.file.path);
      else this.viewed.delete(section.file.path);
      if (this.focused === section) {
        const current = this.viewer.querySelector<HTMLInputElement>(".viewed-toggle input");

        if (current) current.checked = checked;
      }
      this.applyFilter(this.filter, next);
      if (this.focused === null && this.element.classList.contains("focus-mode")) this.toggleFocus();
    } catch (error) {
      input.checked = !checked;
      this.ctrl.store.notify(error instanceof Error ? error.message : String(error));
    } finally {
      input.disabled = false;
    }
  }

  private renderOmitted(file: ChangedFile): HTMLElement {
    const project = this.ctrl.store.get().projects.find((entry) => entry.id === this.changes?.mr.projectId);
    const gitlab = project?.effectivePlatform === "gitlab";
    const message =
      file.omitted === "binary"
        ? "Binary file"
        : file.omitted === "collapsed"
          ? "GitLab collapsed this diff"
          : file.omitted === "too_large"
            ? "The platform left out this diff because of its size"
            : file.status === "renamed"
              ? "Renamed without content changes"
              : "No text changes to show (binary, empty or mode change)";

    return h(
      "div",
      { className: "difftools" },
      h("span", { className: "muted" }, message),
      h(
        "button",
        { className: "compact", type: "button", on: { click: () => void this.openOnPlatform(gitlab) } },
        `Open on ${gitlab ? "GitLab" : "GitHub"}`,
      ),
    );
  }

  private async openOnPlatform(gitlab: boolean): Promise<void> {
    const mr = this.changes?.mr;

    if (mr === undefined) return;

    try {
      await this.ctrl.api.openExternal(mr.projectId, `${mr.webUrl}/${gitlab ? "diffs" : "files"}`);
    } catch (error) {
      this.ctrl.store.notify(error instanceof Error ? error.message : String(error));
    }
  }

  private handleClick(event: Event): void {
    const button = (event.target as Element).closest("button[data-line]");

    if (!(button instanceof HTMLElement)) return;

    const section = this.focused;

    if (section !== null) this.openComposer(section, button, button);
  }

  private openComposer(section: FileSection, gutter: HTMLElement | null, trigger: HTMLElement | null): void {
    const mr = this.changes?.mr;

    if (mr === undefined || !this.canComment) return;

    if (this.composer) this.closeComposer();
    this.trigger = trigger;
    const composer: LineComposer = new LineComposer(
      this.ctrl,
      {
        projectId: mr.projectId,
        mrNumber: mr.number,
        headSha: mr.headSha,
        file: section.file.path,
        line: gutter === null ? null : Number(gutter.getAttribute("data-line")),
      },
      {
        onClose: () => {
          if (this.composer === composer) this.closeComposer();
        },
        onMoveToGeneral: this.onMoveToGeneral,
      },
    );

    this.composer = composer;

    const row = gutter?.closest("[data-index]");

    if (row) row.after(composer.element);
    else this.body.prepend(composer.element);

    composer.focus();
    composer.element.scrollIntoView({ block: "nearest" });
  }

  private focusSection(section: FileSection | null): void {
    const index = section === null ? 0 : this.visible.indexOf(section) + 1;

    this.position.textContent = `${index} / ${this.visible.length}`;
    for (const button of this.element.querySelectorAll<HTMLButtonElement>(".file-step button")) {
      button.disabled = this.visible.length < 2;
    }

    if (section === this.focused) return;

    if (this.composer) this.closeComposer();
    if (this.focused !== null) {
      this.focused.item.removeAttribute("aria-current");
      this.focused.rows = [];
    }

    this.focused = section;
    this.viewer.hidden = section === null;
    if (section === null) {
      replaceContent(this.body);
      replaceContent(this.viewer);
      return;
    }

    section.item.setAttribute("aria-current", "true");
    this.buildBody(section);
    this.body.scrollTop = 0;
    const list = section.item.parentElement;

    if (list !== null) {
      const top = section.item.offsetTop;
      const bottom = top + section.item.offsetHeight;

      if (top < list.scrollTop) list.scrollTop = top;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    }
  }

  private applyFilter(value: string, selected?: string): void {
    this.filter = value;
    const search = this.element.querySelector<HTMLInputElement>("#changes-search");

    if (search !== null && search.value !== value) search.value = value;

    const query = value.trim().toLowerCase();

    this.visible = this.sections.filter((section) => {
      const viewed = this.viewed.has(section.file.path);
      const matches = section.search.includes(query) && !(this.remaining.checked && viewed);

      if (section.item.classList.contains("viewed") !== viewed) {
        section.item.classList.toggle("viewed", viewed);
        section.item.firstElementChild!.textContent = viewed ? "✓" : section.file.status[0]!.toUpperCase();
      }

      if (section.item.hidden === matches) section.item.hidden = !matches;

      return matches;
    });

    for (const group of this.groups) {
      group.heading.hidden = group.sections.every((section) => section.item.hidden);
    }

    if (this.countLabel !== null) {
      const count = this.sections.length;
      const done = this.sections.filter((section) => this.viewed.has(section.file.path)).length;

      this.progress.max = count;
      this.progress.value = done;
      this.countLabel.textContent = `${done} / ${count} viewed`;
      this.countLabel.title = fileCountText(this.visible.length);
    }

    if (this.noMatch !== null) {
      this.noMatch.hidden = this.visible.length > 0;
      this.noMatch.textContent = !query && this.remaining.checked ? "All files viewed" : "No matching files";
    }
    const path = selected ?? this.focused?.file.path;

    this.focusSection(this.visible.find((section) => section.file.path === path) ?? this.visible[0] ?? null);
  }
}
