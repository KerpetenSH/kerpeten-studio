import { CommentMarker } from "../comments/CommentMarker.ts";
import type { StoreFindingInput } from "../storage/ReviewRunRepository.ts";

export interface ParsedReviewOutput {
  readonly raw: Record<string, unknown>;
  readonly configFrom: string | null;
  readonly isPartial: boolean;
  readonly findings: readonly Omit<StoreFindingInput, "snippet" | "commentable">[];
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export class ReviewJsonReader {
  public static replaceSyntheticSha(text: string, syntheticSha: string | null, realBaseSha: string): string {
    if (syntheticSha === null || syntheticSha === "" || syntheticSha === realBaseSha) return text;

    let out = text.split(syntheticSha).join(realBaseSha);
    const shortSynth = syntheticSha.slice(0, 12);
    const shortReal = realBaseSha.slice(0, 12);

    if (shortSynth.length === 12 && shortSynth !== shortReal) {
      out = out.split(shortSynth).join(shortReal);
    }

    return out;
  }

  public static parse(
    stdout: string,
    options: {
      readonly syntheticMergeBaseSha: string | null;
      readonly realBaseSha: string;
      readonly reviewMdStudioApplied: boolean;
      readonly sawPartialNotice: boolean;
    },
  ): ParsedReviewOutput | null {
    const normalized = ReviewJsonReader.replaceSyntheticSha(
      stdout.trim(),
      options.syntheticMergeBaseSha,
      options.realBaseSha,
    );

    if (normalized === "") return null;

    let parsed: unknown;

    try {
      parsed = JSON.parse(normalized);
    } catch {
      return null;
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;

    const raw = parsed as Record<string, unknown>;

    if (!Array.isArray(raw.findings) || !Array.isArray(raw.parts)) return null;

    const configObj = typeof raw.config === "object" && raw.config !== null ? (raw.config as Record<string, unknown>) : null;
    const configFrom = typeof configObj?.from === "string" ? configObj.from : null;

    const commentPlan =
      typeof raw.comment_plan === "object" && raw.comment_plan !== null
        ? (raw.comment_plan as { line_comments?: unknown })
        : null;

    const plannedByFingerprint = new Map<string, { readonly body: string; readonly marker: string }>();

    if (Array.isArray(commentPlan?.line_comments)) {
      for (const item of commentPlan.line_comments) {
        if (typeof item !== "object" || item === null) continue;

        const body = typeof (item as { body?: unknown }).body === "string" ? (item as { body: string }).body : "";
        const fp = CommentMarker.extractFingerprint(body);
        const marker = CommentMarker.extractFromBody(body);

        if (fp !== null && marker !== null) {
          plannedByFingerprint.set(fp, { body, marker });
        }
      }
    }

    const findings: Omit<StoreFindingInput, "snippet" | "commentable">[] = [];

    for (const [index, entry] of raw.findings.entries()) {
      if (typeof entry !== "object" || entry === null) continue;

      const rec = entry as Record<string, unknown>;
      const file = typeof rec.file === "string" ? rec.file : "";
      const startLine = typeof rec.start_line === "number" ? rec.start_line : 1;
      const endLine = typeof rec.end_line === "number" ? rec.end_line : startLine;
      const category = typeof rec.category === "string" ? rec.category : "bug";
      const title = typeof rec.title === "string" ? rec.title : "Untitled finding";
      const fingerprint =
        typeof rec.fingerprint === "string" && rec.fingerprint !== ""
          ? rec.fingerprint
          : `${file}:${startLine}-${endLine}:${index}`;

      const planned = plannedByFingerprint.get(fingerprint);
      const marker = planned?.marker ?? CommentMarker.buildFindingMarker(fingerprint);
      const evidence = typeof rec.evidence === "string" ? rec.evidence : "";
      const rationale = typeof rec.rationale === "string" ? rec.rationale : "";
      const body = typeof rec.body === "string" ? rec.body : "";
      const citesStudioRules =
        options.reviewMdStudioApplied &&
        (evidence.includes("REVIEW.md") || rationale.includes("REVIEW.md") || body.includes("REVIEW.md"));

      findings.push({
        position: index,
        fingerprint,
        file,
        startLine,
        endLine,
        category,
        title,
        priority: typeof rec.priority === "string" ? rec.priority : null,
        score: typeof rec.score === "number" ? rec.score : null,
        verdict: typeof rec.verdict === "string" ? rec.verdict : null,
        action: typeof rec.action === "string" ? rec.action : "stored",
        extraReview: typeof rec.extra_review === "string" ? rec.extra_review : null,
        finding: rec,
        plannedBody: planned?.body ?? null,
        marker,
        citesStudioRules,
      });
    }

    const notReviewed = Array.isArray(raw.not_reviewed_files) ? raw.not_reviewed_files : [];
    const partsNotReviewed = (raw.parts as Record<string, unknown>[]).some(
      (part) => typeof part?.status === "string" && part.status !== "reviewed",
    );
    const extraFailed =
      Array.isArray(raw.extra_reviews) &&
      (raw.extra_reviews as Record<string, unknown>[]).some(
        (extra) => typeof extra?.status === "string" && extra.status !== "ok" && extra.status !== "complete",
      );

    const isPartial = options.sawPartialNotice || notReviewed.length > 0 || partsNotReviewed || extraFailed;

    let inputTokens = 0;
    let outputTokens = 0;

    if (Array.isArray(raw.usage)) {
      for (const entry of raw.usage as Record<string, unknown>[]) {
        if (typeof entry?.input_tokens === "number") inputTokens += entry.input_tokens;

        if (typeof entry?.output_tokens === "number") outputTokens += entry.output_tokens;
      }
    }

    return {
      raw,
      configFrom,
      isPartial,
      findings,
      inputTokens,
      outputTokens,
    };
  }
}
