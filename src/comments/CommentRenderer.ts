import { CommentMarker } from "./CommentMarker.ts";

export interface FindingRenderInput {
  readonly title: string;
  readonly category: string;
  readonly priority: string | null;
  readonly score: number | null;
  readonly verdict: string | null;
  readonly extraReview: string | null;
  readonly finding: Record<string, unknown>;
  readonly plannedBody: string | null;
  readonly marker: string;
}

export class CommentRenderer {
  public static readonly MAX_COMMENT_CHARS = 60_000;

  public static renderFinding(input: FindingRenderInput): string {
    if (input.plannedBody !== null && input.plannedBody.trim() !== "") {
      return input.plannedBody;
    }

    const badge = input.extraReview !== null ? input.extraReview : (input.priority ?? "finding");
    const headerParts = [`**[${badge}] ${CommentRenderer.neutralize(input.title)}**`];

    const metaParts: string[] = [input.category];

    if (input.verdict !== null) metaParts.push(input.verdict);

    if (input.score !== null) metaParts.push(`score ${input.score}`);

    headerParts.push(`_${metaParts.join(" · ")}_`);

    const sections: string[] = [headerParts.join("\n")];
    const body = typeof input.finding.body === "string" ? input.finding.body.trim() : "";

    if (body !== "") sections.push(CommentRenderer.neutralize(body));

    const fix = typeof input.finding.fix === "string" ? input.finding.fix.trim() : "";

    if (fix !== "") sections.push(`**Suggested fix:** ${CommentRenderer.neutralize(fix)}`);

    return CommentMarker.withMarker(sections.join("\n\n"), input.marker);
  }

  public static stripSummaryMarker(summaryBody: string): string {
    return CommentMarker.stripAll(summaryBody);
  }

  public static hasGitLabQuickAction(text: string): boolean {
    for (const line of text.split(/\r?\n/)) {
      if (/^\/[a-z_]+(?:\s|$)/i.test(line.trimStart())) return true;
    }

    return false;
  }

  public static neutralize(text: string): string {
    const lines = text.split(/\r?\n/).map((line) => {
      if (/^\s*\/[a-z_]+(?:\s|$)/i.test(line)) {
        return line.replace(/^(\s*)\//, "$1\\/");
      }

      return line;
    });

    let safe = lines.join("\n");

    safe = safe.replace(/(^|[\s(])@([A-Za-z0-9][A-Za-z0-9_-]*)/g, "$1`@$2`");

    const fenceCount = (safe.match(/```/g) ?? []).length;

    if (fenceCount % 2 === 1) {
      safe = `${safe}\n\`\`\``;
    }

    return safe;
  }
}
