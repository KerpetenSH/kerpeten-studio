import { type DiffLine, UnifiedDiff } from "../../shared/diff/UnifiedDiff.ts";

export interface ComparisonRow {
  readonly header: string | null;
  readonly left: DiffLine | null;
  readonly right: DiffLine | null;
  readonly change: boolean;
}

export function comparePatch(patch: string, split: boolean): ComparisonRow[] {
  const rows: ComparisonRow[] = [];

  for (const hunk of new UnifiedDiff(patch).hunks) {
    const lines = hunk.lines;
    let index = 0;

    while (index < lines.length) {
      const first = index;
      const header = first === 0 ? hunk.header : null;
      const line = lines[index]!;

      if (line.kind === "context") {
        rows.push({ header, left: line, right: line, change: false });
        index++;
        continue;
      }

      const removed: DiffLine[] = [];
      const added: DiffLine[] = [];

      while (index < lines.length && lines[index]!.kind !== "context") {
        const entry = lines[index++]!;

        (entry.kind === "deleted" ? removed : added).push(entry);
      }

      const length = split ? Math.max(removed.length, added.length) : index - first;

      for (let offset = 0; offset < length; offset++) {
        const entry = lines[first + offset]!;
        const left = split ? removed[offset] ?? null : entry.kind === "deleted" ? entry : null;
        const right = split ? added[offset] ?? null : entry.kind === "added" ? entry : null;

        rows.push({ header: offset === 0 ? header : null, left, right, change: offset === 0 });
      }
    }
  }

  return rows;
}

export function changedSpan(text: string, other: string): [number, number] | null {
  const limit = Math.min(text.length, other.length);
  let start = 0;
  let suffix = 0;

  while (start < limit && text[start] === other[start]) start++;
  while (suffix < limit - start && text.at(-suffix - 1) === other.at(-suffix - 1)) suffix++;

  if (start + suffix < 3 || start + suffix === text.length) return null;
  if (start && /[\uDC00-\uDFFF]/.test(text[start]!)) start--;
  if (suffix && /[\uDC00-\uDFFF]/.test(text[text.length - suffix]!)) suffix--;

  return [start, text.length - suffix];
}
