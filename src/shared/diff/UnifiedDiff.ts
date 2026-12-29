export interface DiffLine {
  readonly kind: "added" | "deleted" | "context";
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
}

export interface DiffHunk {
  readonly header: string;
  readonly lines: readonly DiffLine[];
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export class UnifiedDiff {
  public readonly hunks: readonly DiffHunk[];

  public readonly additions: number;

  public readonly deletions: number;

  public constructor(patch: string) {
    const hunks: { header: string; lines: DiffLine[] }[] = [];
    let current: DiffLine[] = [];
    let oldLine = 0;
    let newLine = 0;
    let oldLeft = 0;
    let newLeft = 0;
    let additions = 0;
    let deletions = 0;

    for (const raw of patch.split("\n")) {
      if (oldLeft <= 0 && newLeft <= 0) {
        const match = HUNK_HEADER.exec(raw);

        if (match === null) continue;

        oldLine = Number(match[1]);
        oldLeft = Number(match[2] ?? "1");
        newLine = Number(match[3]);
        newLeft = Number(match[4] ?? "1");
        current = [];
        hunks.push({ header: raw, lines: current });
        continue;
      }

      const text = raw.slice(1);

      if (raw.startsWith("+")) {
        current.push({ kind: "added", oldLine: null, newLine, text });
        newLine += 1;
        newLeft -= 1;
        additions += 1;
      } else if (raw.startsWith("-")) {
        current.push({ kind: "deleted", oldLine, newLine: null, text });
        oldLine += 1;
        oldLeft -= 1;
        deletions += 1;
      } else if (raw.startsWith(" ") || raw === "") {
        current.push({ kind: "context", oldLine, newLine, text });
        oldLine += 1;
        newLine += 1;
        oldLeft -= 1;
        newLeft -= 1;
      }
    }

    this.hunks = hunks;
    this.additions = additions;
    this.deletions = deletions;
  }
}
