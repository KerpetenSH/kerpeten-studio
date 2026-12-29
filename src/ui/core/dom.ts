export type Child = Node | string | number | boolean | null | undefined | readonly Child[];

export interface ElementProps {
  readonly className?: string;
  readonly id?: string;
  readonly type?: string;
  readonly value?: string;
  readonly placeholder?: string;
  readonly title?: string;
  readonly name?: string;
  readonly href?: string;
  readonly src?: string;
  readonly alt?: string;
  readonly rows?: number;
  readonly min?: number;
  readonly max?: number;
  readonly disabled?: boolean;
  readonly checked?: boolean;
  readonly selected?: boolean;
  readonly open?: boolean;
  readonly hidden?: boolean;
  readonly attrs?: Readonly<Record<string, string | null | undefined>>;
  readonly on?: Readonly<Record<string, EventListener>>;
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: ElementProps | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);

  if (props !== undefined && props !== null) {
    if (props.className !== undefined) el.className = props.className;

    if (props.id !== undefined) el.id = props.id;

    if (props.title !== undefined) el.title = props.title;

    if (props.hidden !== undefined) el.hidden = props.hidden;

    if (props.type !== undefined && "type" in el) (el as HTMLInputElement).type = props.type;

    if (props.name !== undefined && "name" in el) (el as HTMLInputElement).name = props.name;

    if (props.placeholder !== undefined && "placeholder" in el) {
      (el as HTMLInputElement).placeholder = props.placeholder;
    }

    if (props.value !== undefined && "value" in el) (el as HTMLInputElement).value = props.value;

    if (props.rows !== undefined && "rows" in el) (el as HTMLTextAreaElement).rows = props.rows;

    if (props.min !== undefined && "min" in el) (el as HTMLInputElement).min = String(props.min);

    if (props.max !== undefined && "max" in el) (el as HTMLInputElement).max = String(props.max);

    if (props.disabled !== undefined && "disabled" in el) (el as HTMLButtonElement).disabled = props.disabled;

    if (props.checked !== undefined && "checked" in el) (el as HTMLInputElement).checked = props.checked;

    if (props.selected !== undefined && "selected" in el) (el as HTMLOptionElement).selected = props.selected;

    if (props.open !== undefined && "open" in el) (el as HTMLDetailsElement).open = props.open;

    if (props.href !== undefined && "href" in el) (el as HTMLAnchorElement).href = props.href;

    if (props.src !== undefined && "src" in el) (el as HTMLImageElement).src = props.src;

    if (props.alt !== undefined && "alt" in el) (el as HTMLImageElement).alt = props.alt;

    if (props.attrs !== undefined) {
      for (const [key, value] of Object.entries(props.attrs)) {
        if (value === null || value === undefined) el.removeAttribute(key);
        else el.setAttribute(key, value);
      }
    }

    if (props.on !== undefined) {
      for (const [event, listener] of Object.entries(props.on)) {
        el.addEventListener(event, listener);
      }
    }
  }

  appendChildren(el, children);

  return el;
}

export function appendChildren(parent: Node, children: readonly Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === true) continue;

    if (Array.isArray(child)) {
      appendChildren(parent, child);
    } else if (child instanceof Node) {
      parent.appendChild(child);
    } else {
      parent.appendChild(document.createTextNode(String(child)));
    }
  }
}

export function replaceContent(target: Element, ...children: Child[]): void {
  const frag = document.createDocumentFragment();

  appendChildren(frag, children);
  target.replaceChildren(frag);
}

export function renderMarkdown(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";

    if (line.trim().startsWith("```")) {
      const codeLines: string[] = [];

      index += 1;

      while (index < lines.length && !(lines[index] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[index] ?? "");
        index += 1;
      }

      frag.appendChild(h("pre", null, h("code", null, codeLines.join("\n"))));
      index += 1;
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.*)$/.exec(line);

    if (headingMatch !== null) {
      const level = headingMatch[1]?.length ?? 1;
      const tag = level === 1 ? "h2" : "h3";

      frag.appendChild(h(tag, null, renderInline(headingMatch[2] ?? "")));
      index += 1;
      continue;
    }

    if (/^[-*]\s+/.test(line)) {
      const items: HTMLElement[] = [];

      while (index < lines.length && /^[-*]\s+/.test(lines[index] ?? "")) {
        items.push(h("li", null, renderInline((lines[index] ?? "").replace(/^[-*]\s+/, ""))));
        index += 1;
      }

      frag.appendChild(h("ul", null, items));
      continue;
    }

    if (line.trim() === "") {
      index += 1;
      continue;
    }

    const paraLines: string[] = [];

    while (
      index < lines.length &&
      (lines[index] ?? "").trim() !== "" &&
      !/^#{1,3}\s+/.test(lines[index] ?? "") &&
      !/^[-*]\s+/.test(lines[index] ?? "") &&
      !(lines[index] ?? "").trim().startsWith("```")
    ) {
      paraLines.push(lines[index] ?? "");
      index += 1;
    }

    frag.appendChild(h("p", null, renderInline(paraLines.join(" "))));
  }

  return frag;
}

function renderInline(text: string): Child[] {
  const parts: Child[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }

    const token = match[0];

    if (token.startsWith("`")) {
      parts.push(h("code", null, token.slice(1, -1)));
    } else if (token.startsWith("**")) {
      parts.push(h("strong", null, token.slice(2, -2)));
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) parts.push(text.slice(lastIndex));

  return parts;
}

export function relativeTime(iso: string | null): string {
  if (iso === null) return "never";

  const ms = Date.now() - Date.parse(iso);

  if (!Number.isFinite(ms)) return iso;

  const sec = Math.max(0, Math.floor(ms / 1000));

  if (sec < 60) return `${sec}s ago`;

  const min = Math.floor(sec / 60);

  if (min < 60) return `${min}m ago`;

  const hrs = Math.floor(min / 60);

  if (hrs < 24) return `${hrs}h ago`;

  const days = Math.floor(hrs / 24);

  return `${days}d ago`;
}
