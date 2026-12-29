const MARKER_LINE = /^<!--\s*kerpeten:[^\n>]*-->\s*$/;

const FINDING_FINGERPRINT = /<!--\s*kerpeten:finding\b[^>]*\bfingerprint=([A-Za-z0-9_.:-]+)[^>]*-->/;

export class CommentMarker {
  public static buildFindingMarker(fingerprint: string): string {
    return `<!-- kerpeten:finding fingerprint=${fingerprint} -->`;
  }

  public static extractFromBody(body: string): string | null {
    const lines = body.trimEnd().split(/\r?\n/);
    const last = lines[lines.length - 1]?.trim() ?? "";

    return MARKER_LINE.test(last) ? last : null;
  }

  public static extractFingerprint(body: string): string | null {
    const match = FINDING_FINGERPRINT.exec(body);

    return match?.[1] ?? null;
  }

  public static stripAll(body: string): string {
    const kept = body
      .split(/\r?\n/)
      .filter((line) => !MARKER_LINE.test(line.trim()));

    return kept.join("\n").trimEnd();
  }

  public static withMarker(body: string, marker: string): string {
    const stripped = CommentMarker.stripAll(body);

    if (stripped === "") return marker;

    return `${stripped}\n\n${marker}`;
  }
}
