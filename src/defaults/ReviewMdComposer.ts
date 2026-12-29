import type { Origin, ReviewMdMode } from "../shared/types/api.ts";

export interface ReviewMdComposeInput {
  readonly mode: ReviewMdMode;
  readonly projectReviewMd: string | null;
  readonly projectAgentsFiles: readonly { readonly name: string; readonly content: string }[];
  readonly studioReviewMd: string | null;
  readonly studioEnabled: boolean;
}

export interface ComposedReviewMdResult {
  readonly ok: boolean;
  readonly injectContent: string | null;
  readonly effectiveContent: string | null;
  readonly origin: Origin | "agents_files" | "none";
  readonly digest: string | null;
  readonly studioApplied: boolean;
  readonly problems: readonly string[];
}

export class ReviewMdComposer {
  public static readonly MAX_CHARS = 40_000;

  public compose(input: ReviewMdComposeInput): ComposedReviewMdResult {
    const studioText =
      input.studioEnabled && input.studioReviewMd !== null && input.studioReviewMd.trim() !== ""
        ? input.studioReviewMd.trim()
        : null;

    const projectReview =
      input.projectReviewMd !== null && input.projectReviewMd.trim() !== "" ? input.projectReviewMd.trim() : null;

    const dedupedAgents = this.dedupeAgents(input.projectAgentsFiles);

    if (input.mode === "project") {
      if (projectReview !== null) {
        return this.ok(null, projectReview, "project", false);
      }

      if (dedupedAgents.length > 0) {
        return this.ok(null, this.formatAgents(dedupedAgents), "agents_files", false);
      }

      return this.ok(null, null, "none", false);
    }

    if (input.mode === "studio") {
      if (studioText === null) return this.ok(null, null, "none", false);

      return this.checked(studioText, "studio", true);
    }

    if (input.mode === "append") {
      if (projectReview !== null && studioText !== null) {
        const combined = `${projectReview}\n\n## Studio review rules\n\n${studioText}`;

        return this.checked(combined, "override", true);
      }

      if (projectReview !== null) return this.ok(null, projectReview, "project", false);

      if (studioText !== null) {
        if (dedupedAgents.length > 0) {
          const combined = `${studioText}\n\n## Project rules\n\n${this.formatAgents(dedupedAgents)}`;

          return this.checked(combined, "studio", true);
        }

        return this.checked(studioText, "studio", true);
      }

      if (dedupedAgents.length > 0) return this.ok(null, this.formatAgents(dedupedAgents), "agents_files", false);

      return this.ok(null, null, "none", false);
    }

    if (projectReview !== null) {
      return this.ok(null, projectReview, "project", false);
    }

    if (studioText === null) {
      if (dedupedAgents.length > 0) return this.ok(null, this.formatAgents(dedupedAgents), "agents_files", false);

      return this.ok(null, null, "none", false);
    }

    if (dedupedAgents.length > 0) {
      const combined = `${studioText}\n\n## Project rules\n\n${this.formatAgents(dedupedAgents)}`;

      return this.checked(combined, "studio", true);
    }

    return this.checked(studioText, "studio", true);
  }

  private checked(content: string, origin: Origin, studioApplied: boolean): ComposedReviewMdResult {
    if (content.length > ReviewMdComposer.MAX_CHARS) {
      return {
        ok: false,
        injectContent: null,
        effectiveContent: null,
        origin: "none",
        digest: null,
        studioApplied: false,
        problems: [
          `Combined REVIEW.md is ${content.length} characters, exceeding Kerpeten's ${ReviewMdComposer.MAX_CHARS}-character limit`,
        ],
      };
    }

    return this.ok(content, content, origin, studioApplied);
  }

  private ok(
    injectContent: string | null,
    effectiveContent: string | null,
    origin: Origin | "agents_files" | "none",
    studioApplied: boolean,
  ): ComposedReviewMdResult {
    const digest =
      effectiveContent === null
        ? null
        : new Bun.CryptoHasher("sha256").update(effectiveContent).digest("hex").slice(0, 16);

    return {
      ok: true,
      injectContent,
      effectiveContent,
      origin,
      digest,
      studioApplied,
      problems: [],
    };
  }

  private dedupeAgents(
    files: readonly { readonly name: string; readonly content: string }[],
  ): readonly { readonly name: string; readonly content: string }[] {
    const seen = new Set<string>();
    const out: { readonly name: string; readonly content: string }[] = [];

    for (const file of files) {
      const trimmed = file.content.trim();

      if (trimmed === "" || seen.has(trimmed)) continue;

      seen.add(trimmed);
      out.push({ name: file.name, content: trimmed });
    }

    return out;
  }

  private formatAgents(files: readonly { readonly name: string; readonly content: string }[]): string {
    return files.map((file) => `### ${file.name}\n\n${file.content}`).join("\n\n");
  }
}
