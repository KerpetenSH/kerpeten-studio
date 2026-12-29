import { UnifiedDiff } from "../shared/diff/UnifiedDiff.ts";

export interface DiffLineEntry {
  readonly kind: "added" | "unchanged";
  readonly newLine: number;
  readonly oldLine?: number;
}

export class GitLabDiffLines {
  private readonly lines = new Map<number, DiffLineEntry>();

  public constructor(diffText: string) {
    for (const hunk of new UnifiedDiff(diffText).hunks) {
      for (const line of hunk.lines) {
        if (line.newLine === null) continue;

        this.lines.set(
          line.newLine,
          line.kind === "added" || line.oldLine === null
            ? { kind: "added", newLine: line.newLine }
            : { kind: "unchanged", newLine: line.newLine, oldLine: line.oldLine },
        );
      }
    }
  }

  public get empty(): boolean {
    return this.lines.size === 0;
  }

  public at(newLine: number): DiffLineEntry | undefined {
    return this.lines.get(newLine);
  }

  public hasRange(startLine: number, endLine: number): boolean {
    if (startLine < 1 || endLine < startLine || endLine - startLine + 1 > this.lines.size) return false;

    for (let line = startLine; line <= endLine; line += 1) {
      if (!this.lines.has(line)) return false;
    }

    return true;
  }

  public allAddedLines(): Set<number> {
    const added = new Set<number>();

    for (const [lineNo, entry] of this.lines.entries()) {
      if (entry.kind === "added") added.add(lineNo);
    }

    return added;
  }
}
