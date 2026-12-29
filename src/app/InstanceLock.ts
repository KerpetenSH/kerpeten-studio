import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

export interface LockRecord {
  readonly pid: number;
  readonly port: number;
  readonly secret: string;
}

export class InstanceLock {
  private readonly lockPath: string;

  private heldSecret: string | null = null;

  public constructor(lockPath: string) {
    this.lockPath = lockPath;
  }

  public readExisting(): LockRecord | null {
    if (!existsSync(this.lockPath)) return null;

    try {
      const parsed = JSON.parse(readFileSync(this.lockPath, "utf8")) as Record<string, unknown>;

      if (
        typeof parsed.pid === "number" &&
        typeof parsed.port === "number" &&
        typeof parsed.secret === "string" &&
        parsed.secret.length >= 16
      ) {
        return { pid: parsed.pid, port: parsed.port, secret: parsed.secret };
      }

      return null;
    } catch {
      return null;
    }
  }

  public async probeExisting(): Promise<LockRecord | null> {
    const existing = this.readExisting();

    if (existing === null) return null;

    try {
      process.kill(existing.pid, 0);
    } catch {
      this.removeQuietly();

      return null;
    }

    try {
      const response = await fetch(`http://127.0.0.1:${existing.port}/api/health`, {
        signal: AbortSignal.timeout(1500),
      });

      if (!response.ok) return null;

      const body = (await response.json()) as Record<string, unknown>;

      if (body.app !== "kerpeten-studio") return null;

      return existing;
    } catch {
      return null;
    }
  }

  public acquire(port: number): string {
    const secret = randomBytes(32).toString("hex");
    const payload = JSON.stringify({ pid: process.pid, port, secret });
    const tempPath = `${this.lockPath}.${process.pid}.tmp`;

    writeFileSync(tempPath, payload, { mode: 0o600 });
    renameSync(tempPath, this.lockPath);
    this.heldSecret = secret;

    return secret;
  }

  public verifySecret(candidate: string | null): boolean {
    if (this.heldSecret === null || candidate === null) return false;

    if (candidate.length !== this.heldSecret.length) return false;

    let diff = 0;

    for (let i = 0; i < candidate.length; i += 1) {
      diff |= candidate.charCodeAt(i) ^ this.heldSecret.charCodeAt(i);
    }

    return diff === 0;
  }

  public release(): void {
    const existing = this.readExisting();

    if (existing !== null && existing.pid === process.pid) {
      this.removeQuietly();
    }

    this.heldSecret = null;
  }

  private removeQuietly(): void {
    try {
      rmSync(this.lockPath, { force: true });
    } catch {
      return;
    }
  }
}
