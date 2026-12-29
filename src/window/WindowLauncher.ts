import { spawn, type ChildProcess } from "node:child_process";
import type { SettingsRepository } from "../storage/SettingsRepository.ts";

interface RendererStep {
  readonly id: string;
  readonly env: Record<string, string | undefined>;
}

const RENDERER_STEPS: readonly RendererStep[] = [
  { id: "default", env: {} },
  { id: "no-dmabuf", env: { WEBKIT_DISABLE_DMABUF_RENDERER: "1" } },
  { id: "x11-no-dmabuf", env: { WEBKIT_DISABLE_DMABUF_RENDERER: "1", GDK_BACKEND: "x11" } },
];

export interface WindowLaunchOptions {
  readonly issueStartUrl: () => string;
  readonly origin: string;
  readonly iconPath: string | null;
  readonly onAllClosed: () => void;
  readonly entryArgv: readonly string[];
}

export class WindowLauncher {
  private readonly settings: SettingsRepository;

  private activeChild: ChildProcess | null = null;

  public constructor(settings: SettingsRepository) {
    this.settings = settings;
  }

  public async launch(options: WindowLaunchOptions): Promise<"webview" | "browser"> {
    if (process.platform !== "linux") {
      this.openInBrowser(options.issueStartUrl());

      return "browser";
    }

    const saved = this.settings.getAll().windowRenderer;
    const ordered = this.orderSteps(saved);

    for (const step of ordered) {
      const outcome = await this.tryStep(step, options);

      if (outcome === "loaded") {
        if (saved !== step.id) this.settings.patch({ windowRenderer: step.id });

        return "webview";
      }

      if (outcome === "unsupported") break;
    }

    process.stderr.write("Native WebView could not initialize; opening Kerpeten Studio in your browser.\n");
    this.openInBrowser(options.issueStartUrl());

    return "browser";
  }

  public openInBrowser(url: string): void {
    const command = process.platform === "darwin" ? "open" : "xdg-open";

    try {
      const child = spawn(command, [url], { detached: true, stdio: "ignore" });

      child.unref();
    } catch {
      process.stderr.write(`Open Kerpeten Studio at ${url}\n`);
    }
  }

  public close(): void {
    if (this.activeChild !== null && !this.activeChild.killed) {
      try {
        this.activeChild.kill("SIGTERM");
      } catch {
        return;
      }
    }

    this.activeChild = null;
  }

  private orderSteps(saved: string | null): RendererStep[] {
    if (saved === null) return [...RENDERER_STEPS];

    const preferred = RENDERER_STEPS.find((step) => step.id === saved);

    if (preferred === undefined) return [...RENDERER_STEPS];

    return [preferred, ...RENDERER_STEPS.filter((step) => step.id !== saved)];
  }

  private tryStep(
    step: RendererStep,
    options: WindowLaunchOptions,
  ): Promise<"loaded" | "failed" | "unsupported"> {
    return new Promise((resolve) => {
      const [cmd, ...baseArgs] = options.entryArgv;

      if (cmd === undefined) {
        resolve("unsupported");

        return;
      }

      const startUrl = options.issueStartUrl();
      const childEnv: Record<string, string> = {};

      for (const [key, value] of Object.entries(process.env)) {
        if (value !== undefined) childEnv[key] = value;
      }

      for (const [key, value] of Object.entries(step.env)) {
        if (value === undefined) delete childEnv[key];
        else childEnv[key] = value;
      }

      childEnv.KERPETEN_STUDIO_WINDOW_URL = startUrl;
      childEnv.KERPETEN_STUDIO_WINDOW_ORIGIN = options.origin;
      childEnv.KERPETEN_STUDIO_WINDOW_TITLE = "Kerpeten Studio";

      if (options.iconPath !== null) {
        childEnv.KERPETEN_STUDIO_WINDOW_ICON = options.iconPath;
      }

      const child = spawn(cmd, [...baseArgs, "__window"], {
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let settled = false;
      let loaded = false;
      let stdoutBuffer = "";

      const finish = (outcome: "loaded" | "failed" | "unsupported"): void => {
        if (settled) return;

        settled = true;
        clearTimeout(timer);
        resolve(outcome);
      };

      const timer = setTimeout(() => {
        if (!loaded) {
          try {
            child.kill("SIGKILL");
          } catch {
            return;
          }

          finish("failed");
        }
      }, 8000);

      timer.unref();

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutBuffer += chunk.toString("utf8");
        const lines = stdoutBuffer.split(/\r?\n/);

        stdoutBuffer = lines.pop() ?? "";

        for (const line of lines) {
          if (line.trim() === "") continue;

          try {
            const msg = JSON.parse(line) as { event?: string };

            if (msg.event === "loaded") {
              loaded = true;
              this.activeChild = child;
              finish("loaded");
            } else if (msg.event === "no_display" || msg.event === "unsupported") {
              finish("unsupported");
            }
          } catch {
            continue;
          }
        }
      });

      child.on("close", (code, signal) => {
        if (this.activeChild === child) this.activeChild = null;

        if (!settled) {
          finish(code === 3 ? "unsupported" : "failed");

          return;
        }

        if (loaded) {
          if (code === 4 || signal !== null) {
            void this.launch(options);
          } else {
            options.onAllClosed();
          }
        }
      });

      child.on("error", () => {
        finish("failed");
      });
    });
  }
}
