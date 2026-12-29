import type { KnownPlatform, PlatformKind } from "../shared/types/api.ts";

export interface ParsedRemote {
  readonly host: string;
  readonly path: string;
  readonly platform: PlatformKind;
}

const SCP_PATTERN = /^(?:[^@/\s]+@)?([A-Za-z0-9.-]+):(.+)$/;

export class RemoteAddress {
  public static parse(
    rawUrl: string,
    knownHosts: { readonly github?: ReadonlySet<string>; readonly gitlab?: ReadonlySet<string> } = {},
  ): ParsedRemote | null {
    const trimmed = rawUrl.trim();

    if (trimmed === "") return null;

    let host: string;
    let rawPath: string;

    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
      let parsed: URL;

      try {
        parsed = new URL(trimmed);
      } catch {
        return null;
      }

      if (parsed.hostname === "") return null;

      host = parsed.hostname.toLowerCase();
      rawPath = parsed.pathname;
    } else {
      const match = SCP_PATTERN.exec(trimmed);

      if (match === null || match[1] === undefined || match[2] === undefined) return null;

      host = match[1].toLowerCase();
      rawPath = match[2];
    }

    const cleanedPath = rawPath
      .replace(/^\/+/, "")
      .replace(/\/+$/, "")
      .replace(/\.git$/i, "");

    const segments = cleanedPath.split("/").filter((part) => part.length > 0);

    if (segments.length < 2) return null;

    const normalizedPath = segments.join("/");
    const platform = RemoteAddress.detectPlatform(host, knownHosts);

    return {
      host,
      path: normalizedPath,
      platform,
    };
  }

  public static detectPlatform(
    host: string,
    knownHosts: { readonly github?: ReadonlySet<string>; readonly gitlab?: ReadonlySet<string> } = {},
  ): PlatformKind {
    const lower = host.toLowerCase();

    if (lower === "github.com" || knownHosts.github?.has(lower)) return "github";

    if (lower === "gitlab.com" || knownHosts.gitlab?.has(lower)) return "gitlab";

    if (lower.includes("gitlab")) return "gitlab";

    if (lower.includes("github")) return "github";

    return "unknown";
  }

  public static effectivePlatform(detected: PlatformKind, override: KnownPlatform | null): PlatformKind {
    return override ?? detected;
  }
}
