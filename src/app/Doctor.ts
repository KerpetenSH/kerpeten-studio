import type { CommandRunner } from "../process/CommandRunner.ts";
import type { KerpetenCli } from "../review/KerpetenCli.ts";
import type { SystemStatus, ToolCheck } from "../shared/types/api.ts";

export class Doctor {
  private static readonly CACHE_TTL_MS = 60_000;

  private readonly runner: CommandRunner;

  private readonly kerpeten: KerpetenCli;

  private readonly appVersion: string;

  private cachedStatus: { readonly value: SystemStatus; readonly expiresAt: number } | null = null;

  private inFlightInspect: Promise<SystemStatus> | null = null;

  private cachedHosts: { readonly value: { readonly github: Set<string>; readonly gitlab: Set<string> }; readonly expiresAt: number } | null = null;

  private inFlightHosts: Promise<{ readonly github: Set<string>; readonly gitlab: Set<string> }> | null = null;

  public constructor(runner: CommandRunner, kerpeten: KerpetenCli, appVersion: string) {
    this.runner = runner;
    this.kerpeten = kerpeten;
    this.appVersion = appVersion;
  }

  public async inspect(forceRefresh = false): Promise<SystemStatus> {
    if (!forceRefresh && this.cachedStatus !== null && Date.now() < this.cachedStatus.expiresAt) {
      return this.cachedStatus.value;
    }

    if (!forceRefresh && this.inFlightInspect !== null) {
      return this.inFlightInspect;
    }

    const promise = this.inspectFresh(forceRefresh).then((status) => {
      const expiresAt = Date.now() + Doctor.CACHE_TTL_MS;

      this.cachedStatus = { value: status, expiresAt };
      this.cachedHosts = {
        value: {
          github: new Set(status.accounts.github.map((entry) => entry.host.toLowerCase())),
          gitlab: new Set(status.accounts.gitlab.map((entry) => entry.host.toLowerCase())),
        },
        expiresAt,
      };

      return status;
    });

    this.inFlightInspect = promise;

    try {
      return await promise;
    } finally {
      if (this.inFlightInspect === promise) this.inFlightInspect = null;
    }
  }

  public async knownHosts(forceRefresh = false): Promise<{ readonly github: Set<string>; readonly gitlab: Set<string> }> {
    if (!forceRefresh && this.cachedHosts !== null && Date.now() < this.cachedHosts.expiresAt) {
      return {
        github: new Set(this.cachedHosts.value.github),
        gitlab: new Set(this.cachedHosts.value.gitlab),
      };
    }

    if (!forceRefresh && this.inFlightInspect !== null) {
      const status = await this.inFlightInspect;

      return {
        github: new Set(status.accounts.github.map((entry) => entry.host.toLowerCase())),
        gitlab: new Set(status.accounts.gitlab.map((entry) => entry.host.toLowerCase())),
      };
    }

    if (!forceRefresh && this.inFlightHosts !== null) {
      const hosts = await this.inFlightHosts;

      return { github: new Set(hosts.github), gitlab: new Set(hosts.gitlab) };
    }

    const promise = Promise.all([this.parseGhAuth(), this.parseGlabAuth()]).then(([gh, glab]) => {
      const value = {
        github: new Set(gh.map((entry) => entry.host.toLowerCase())),
        gitlab: new Set(glab.map((entry) => entry.host.toLowerCase())),
      };

      this.cachedHosts = { value, expiresAt: Date.now() + Doctor.CACHE_TTL_MS };

      return value;
    });

    this.inFlightHosts = promise;

    try {
      const hosts = await promise;

      return { github: new Set(hosts.github), gitlab: new Set(hosts.gitlab) };
    } finally {
      if (this.inFlightHosts === promise) this.inFlightHosts = null;
    }
  }

  private async inspectFresh(forceRefresh: boolean): Promise<SystemStatus> {
    const kerpetenResolvePromise = this.kerpeten.resolve(forceRefresh);
    const [gitCheck, ghCheck, glabCheck, kerpetenResolved, chatgptAuth, ghAccounts, glabAccounts, webkitCheck] =
      await Promise.all([
        this.checkBinary("git", ["git", "--version"]),
        this.checkBinary("gh", ["gh", "--version"]),
        this.checkBinary("glab", ["glab", "--version"]),
        kerpetenResolvePromise,
        kerpetenResolvePromise.then((resolved) => this.kerpeten.authStatus(resolved)),
        this.parseGhAuth(),
        this.parseGlabAuth(),
        this.checkWebKit(),
      ]);

    const kerpetenCheck: ToolCheck = {
      name: "kerpeten",
      available: kerpetenResolved.version !== null,
      version: kerpetenResolved.version,
      path: kerpetenResolved.displayPath,
      detail: kerpetenResolved.problem,
      ok: kerpetenResolved.ok,
    };

    const bunCheck: ToolCheck = {
      name: "bun",
      available: true,
      version: Bun.version,
      path: process.execPath,
      detail: null,
      ok: true,
    };

    const tools: ToolCheck[] = [bunCheck, gitCheck, kerpetenCheck, ghCheck, glabCheck, webkitCheck];
    const problems: string[] = [];

    for (const tool of tools) {
      if (!tool.ok && tool.name !== "glab" && tool.name !== "gh") {
        problems.push(tool.detail ?? `${tool.name} is unavailable`);
      }
    }

    if (!ghCheck.ok && !glabCheck.ok) {
      problems.push("Neither gh nor glab is installed; install at least one forge CLI");
    }

    return {
      appVersion: this.appVersion,
      platform: `${process.platform}-${process.arch}`,
      tools,
      accounts: {
        github: ghAccounts,
        gitlab: glabAccounts,
        chatgpt: chatgptAuth,
      },
      problems,
    };
  }

  private async checkBinary(name: string, argv: readonly string[]): Promise<ToolCheck> {
    const res = await this.runner.run(argv, { timeoutMs: 10_000 });

    if (res.exitCode !== 0) {
      return {
        name,
        available: false,
        version: null,
        path: null,
        detail: `${name} not found on PATH`,
        ok: false,
      };
    }

    const firstLine = (res.stdout.trim().split(/\r?\n/)[0] ?? "").trim();
    const versionMatch = /(\d+\.\d+(?:\.\d+)?)/.exec(firstLine);

    return {
      name,
      available: true,
      version: versionMatch?.[1] ?? firstLine,
      path: Bun.which(name),
      detail: null,
      ok: true,
    };
  }

  private async checkWebKit(): Promise<ToolCheck> {
    if (process.platform !== "linux") {
      return {
        name: "webview",
        available: false,
        version: null,
        path: null,
        detail: "Native WebView host is Linux GTK3/WebKit2GTK in v1; --browser mode is used here",
        ok: true,
      };
    }

    const res = await this.runner.run(["ldconfig", "-p"], { timeoutMs: 5_000 });
    const hasGtk = res.stdout.includes("libgtk-3.so.0");
    const hasWebkit = res.stdout.includes("libwebkit2gtk-4.1.so.0");

    return {
      name: "webview",
      available: hasGtk && hasWebkit,
      version: hasWebkit ? "webkit2gtk-4.1" : null,
      path: hasWebkit ? "libwebkit2gtk-4.1.so.0" : null,
      detail: hasGtk && hasWebkit ? null : "Missing libgtk-3.so.0 or libwebkit2gtk-4.1.so.0; browser fallback available",
      ok: hasGtk && hasWebkit,
    };
  }

  private async parseGhAuth(): Promise<{ readonly host: string; readonly account: string | null; readonly loggedIn: boolean }[]> {
    const res = await this.runner.run(["gh", "auth", "status"], { timeoutMs: 10_000 });
    const text = `${res.stdout}\n${res.stderr}`;
    const hosts: { readonly host: string; readonly account: string | null; readonly loggedIn: boolean }[] = [];
    let currentHost: string | null = null;

    for (const rawLine of text.split(/\r?\n/)) {
      const trimmed = rawLine.trim();

      if (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(trimmed)) {
        currentHost = trimmed.toLowerCase();
        continue;
      }

      const loggedMatch = /Logged in to\s+([^\s]+)\s+account\s+([^\s(]+)/i.exec(trimmed);

      if (loggedMatch !== null && loggedMatch[1] !== undefined) {
        hosts.push({
          host: loggedMatch[1].toLowerCase(),
          account: loggedMatch[2] ?? null,
          loggedIn: true,
        });
        continue;
      }

      if (currentHost !== null && trimmed.toLowerCase().includes("logged in")) {
        const acctMatch = /account\s+([^\s(]+)/i.exec(trimmed);

        hosts.push({ host: currentHost, account: acctMatch?.[1] ?? null, loggedIn: true });
        currentHost = null;
      }
    }

    return hosts;
  }

  private async parseGlabAuth(): Promise<{ readonly host: string; readonly account: string | null; readonly loggedIn: boolean }[]> {
    const res = await this.runner.run(["glab", "auth", "status"], {
      env: { GLAB_COLOR: "never", GLAB_CHECK_UPDATE: "false" },
      timeoutMs: 10_000,
    });

    const text = `${res.stdout}\n${res.stderr}`;
    const hosts: { readonly host: string; readonly account: string | null; readonly loggedIn: boolean }[] = [];

    for (const rawLine of text.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      const match = /Logged in to\s+([^\s]+)\s+as\s+([^\s(]+)/i.exec(trimmed);

      if (match !== null && match[1] !== undefined) {
        hosts.push({
          host: match[1].toLowerCase(),
          account: match[2] ?? null,
          loggedIn: true,
        });
      }
    }

    return hosts;
  }
}
