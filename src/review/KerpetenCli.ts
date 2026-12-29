import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { CommandRunner } from "../process/CommandRunner.ts";
import type { SettingsRepository } from "../storage/SettingsRepository.ts";

export interface ResolvedKerpetenCli {
  readonly ok: boolean;
  readonly argvPrefix: readonly string[] | null;
  readonly displayPath: string | null;
  readonly version: string | null;
  readonly problem: string | null;
}

const MIN_VERSION = [0, 17, 0] as const;

interface CachedResolve {
  readonly key: string;
  readonly resolved: ResolvedKerpetenCli;
  readonly expiresAt: number;
}

export class KerpetenCli {
  private static readonly RESOLVE_TTL_MS = 60_000;

  private readonly runner: CommandRunner;

  private readonly settings: SettingsRepository;

  private cachedResolve: CachedResolve | null = null;

  private inFlightResolve: { readonly key: string; readonly promise: Promise<ResolvedKerpetenCli> } | null = null;

  public constructor(runner: CommandRunner, settings: SettingsRepository) {
    this.runner = runner;
    this.settings = settings;
  }

  public static meetsMinVersion(version: string): boolean {
    const match = /(\d+)\.(\d+)\.(\d+)/.exec(version);

    if (match === null) return false;

    const major = Number.parseInt(match[1] ?? "0", 10);
    const minor = Number.parseInt(match[2] ?? "0", 10);
    const patch = Number.parseInt(match[3] ?? "0", 10);

    if (major !== MIN_VERSION[0]) return major > MIN_VERSION[0];

    if (minor !== MIN_VERSION[1]) return minor > MIN_VERSION[1];

    return patch >= MIN_VERSION[2];
  }

  public async resolve(forceRefresh = false): Promise<ResolvedKerpetenCli> {
    const configured = process.env.KERPETEN_BIN ?? this.settings.getAll().kerpetenBin ?? "";
    const cacheKey = configured.trim();

    if (!forceRefresh && this.cachedResolve !== null && this.cachedResolve.key === cacheKey && Date.now() < this.cachedResolve.expiresAt) {
      return this.cachedResolve.resolved;
    }

    if (!forceRefresh && this.inFlightResolve !== null && this.inFlightResolve.key === cacheKey) {
      return this.inFlightResolve.promise;
    }

    const promise = this.resolveFresh(cacheKey).then((resolved) => {
      this.cachedResolve = {
        key: cacheKey,
        resolved,
        expiresAt: Date.now() + KerpetenCli.RESOLVE_TTL_MS,
      };

      return resolved;
    });

    const entry = { key: cacheKey, promise };

    this.inFlightResolve = entry;

    try {
      return await promise;
    } finally {
      if (this.inFlightResolve === entry) this.inFlightResolve = null;
    }
  }

  public async authStatus(resolvedInput?: ResolvedKerpetenCli): Promise<{ readonly loggedIn: boolean; readonly detail: string | null }> {
    const resolved = resolvedInput ?? (await this.resolve());

    if (!resolved.ok || resolved.argvPrefix === null) {
      return { loggedIn: false, detail: resolved.problem };
    }

    const res = await this.runner.run([...resolved.argvPrefix, "auth", "status"], { timeoutMs: 10_000 });
    const output = (res.stdout.trim() || res.stderr.trim()) || null;
    const lower = (output ?? "").toLowerCase();
    const notSignedIn = lower.includes("not signed in") || lower.includes("not logged in") || lower.includes("expired");

    return {
      loggedIn: res.exitCode === 0 && output !== null && !notSignedIn,
      detail: output,
    };
  }

  private async resolveFresh(configured: string): Promise<ResolvedKerpetenCli> {
    const candidates: { readonly argv: readonly string[]; readonly label: string }[] = [];

    if (configured !== "") {
      if (configured.endsWith(".ts")) {
        candidates.push({ argv: [process.execPath, configured], label: configured });
      } else {
        candidates.push({ argv: [configured], label: configured });
      }
    }

    const siblingHarness = resolve(dirname(import.meta.dir), "..", "..", "kerpeten-harness", "scripts", "kerpeten.ts");

    candidates.push({ argv: ["kerpeten"], label: "kerpeten" });

    if (existsSync(siblingHarness)) {
      candidates.push({ argv: [process.execPath, siblingHarness], label: siblingHarness });
    }

    let firstFound: { readonly label: string; readonly version: string } | null = null;

    for (const candidate of candidates) {
      const res = await this.runner.run([...candidate.argv, "--version"], { timeoutMs: 10_000 });

      if (res.exitCode !== 0) continue;

      const version = res.stdout.trim().split(/\s+/)[0] ?? "";

      if (version === "") continue;

      if (firstFound === null) firstFound = { label: candidate.label, version };

      if (KerpetenCli.meetsMinVersion(version)) {
        return {
          ok: true,
          argvPrefix: candidate.argv,
          displayPath: candidate.label,
          version,
          problem: null,
        };
      }
    }

    if (firstFound !== null) {
      return {
        ok: false,
        argvPrefix: null,
        displayPath: firstFound.label,
        version: firstFound.version,
        problem: `Found kerpeten ${firstFound.version} at ${firstFound.label}, but Kerpeten Studio requires >= 0.17.0`,
      };
    }

    return {
      ok: false,
      argvPrefix: null,
      displayPath: null,
      version: null,
      problem: "kerpeten CLI (>= 0.17.0) not found on PATH or in Settings",
    };
  }
}
