import { randomBytes } from "node:crypto";

interface PendingNonce {
  readonly expiresAt: number;
}

export class SessionGuard {
  public static readonly MAX_BODY_BYTES = 1_048_576;

  public static readonly CSP_HEADER =
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

  private readonly expectedHost: string;

  private readonly expectedOrigin: string;

  private readonly nonces = new Map<string, PendingNonce>();

  private readonly tokens = new Set<string>();

  public constructor(port: number) {
    this.expectedHost = `127.0.0.1:${port}`;
    this.expectedOrigin = `http://127.0.0.1:${port}`;
  }

  public get origin(): string {
    return this.expectedOrigin;
  }

  public issueNonce(ttlMs = 60_000): string {
    this.pruneExpiredNonces();
    const nonce = randomBytes(32).toString("hex");

    this.nonces.set(nonce, { expiresAt: Date.now() + ttlMs });

    return nonce;
  }

  public exchangeNonce(nonce: string): string | null {
    this.pruneExpiredNonces();
    const entry = this.nonces.get(nonce);

    if (entry === undefined) return null;

    this.nonces.delete(nonce);

    if (Date.now() > entry.expiresAt) return null;

    const token = randomBytes(32).toString("hex");

    this.tokens.add(token);

    return token;
  }

  public validateHostAndOrigin(request: Request): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
    const host = request.headers.get("host");

    if (host !== this.expectedHost) {
      return { ok: false, reason: `Forbidden Host header: ${host ?? "(missing)"}` };
    }

    const origin = request.headers.get("origin");

    if (origin !== null && origin !== this.expectedOrigin) {
      return { ok: false, reason: `Forbidden Origin header: ${origin}` };
    }

    return { ok: true };
  }

  public isAuthorized(request: Request): boolean {
    const auth = request.headers.get("authorization");

    if (auth === null || !auth.startsWith("Bearer ")) return false;

    const token = auth.slice("Bearer ".length).trim();

    return this.tokens.has(token);
  }

  public securityHeaders(contentType?: string): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Security-Policy": SessionGuard.CSP_HEADER,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": "no-store",
    };

    if (contentType !== undefined) headers["Content-Type"] = contentType;

    return headers;
  }

  private pruneExpiredNonces(): void {
    const now = Date.now();

    for (const [key, entry] of this.nonces.entries()) {
      if (now > entry.expiresAt) this.nonces.delete(key);
    }
  }
}
