import { spawn as nodeSpawn } from "node:child_process";

export interface CommandOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string | undefined>;
  readonly stdin?: string | Uint8Array;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly signal?: AbortSignal;
  readonly detached?: boolean;
  readonly onStderrLine?: (line: string) => void;
  readonly onStdoutChunk?: (chunk: Uint8Array) => void;
}

export interface CommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
  readonly truncated: boolean;
  readonly pid: number;
}

export interface SpawnedProcessHandle {
  readonly pid: number;
  readonly detached: boolean;
  killGroup(): void;
  readonly result: Promise<CommandResult>;
}

export class CommandRunner {
  private static readonly DEFAULT_TIMEOUT_MS = 120_000;

  private static readonly DEFAULT_MAX_BYTES = 20 * 1024 * 1024;

  public static cleanEnv(overrides?: Record<string, string | undefined>): Record<string, string> {
    const env: Record<string, string> = {};

    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) env[key] = value;
    }

    if (overrides !== undefined) {
      for (const [key, value] of Object.entries(overrides)) {
        if (value === undefined) delete env[key];
        else env[key] = value;
      }
    }

    return env;
  }

  public static killProcessGroup(pid: number, detached: boolean): void {
    if (pid <= 0) return;

    try {
      process.kill(detached ? -pid : pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        return;
      }
    }

    setTimeout(() => {
      try {
        process.kill(detached ? -pid : pid, "SIGKILL");
      } catch {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          return;
        }
      }
    }, 5000).unref();
  }

  public spawn(argv: readonly string[], options: CommandOptions = {}): SpawnedProcessHandle {
    const command = argv[0];

    if (command === undefined || command === "") {
      throw new RangeError("CommandRunner.spawn requires a non-empty command");
    }

    const args = argv.slice(1);
    const timeoutMs = options.timeoutMs ?? CommandRunner.DEFAULT_TIMEOUT_MS;
    const maxBytes = options.maxOutputBytes ?? CommandRunner.DEFAULT_MAX_BYTES;
    const detached = options.detached === true;
    const env = CommandRunner.cleanEnv(options.env);

    const stdinData =
      options.stdin === undefined
        ? undefined
        : typeof options.stdin === "string"
          ? Buffer.from(options.stdin, "utf8")
          : Buffer.from(options.stdin);

    const child = nodeSpawn(command, args, {
      cwd: options.cwd,
      env,
      detached,
      stdio: [stdinData === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });

    const pid = child.pid ?? 0;

    if (stdinData !== undefined && child.stdin !== null) {
      child.stdin.on("error", () => {});
      child.stdin.end(stdinData);
    }

    let timedOut = false;
    let cancelled = false;
    let truncated = false;

    const kill = (): void => {
      CommandRunner.killProcessGroup(pid, detached);
    };

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            kill();
          }, timeoutMs)
        : undefined;

    if (timer !== undefined) timer.unref();

    const onAbort = (): void => {
      cancelled = true;
      kill();
    };

    if (options.signal !== undefined) {
      if (options.signal.aborted) {
        onAbort();
      } else {
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    const result = new Promise<CommandResult>((resolve) => {
      const stdoutChunks: Buffer[] = [];
      let stdoutBytes = 0;
      const stderrChunks: Buffer[] = [];
      let stderrBytes = 0;
      const decoder = new TextDecoder("utf-8", { fatal: false });
      let stderrLineBuffer = "";

      child.stdout?.on("data", (chunk: Buffer) => {
        if (options.onStdoutChunk) options.onStdoutChunk(chunk);

        if (stdoutBytes + chunk.byteLength <= maxBytes) {
          stdoutChunks.push(chunk);
          stdoutBytes += chunk.byteLength;
        } else {
          const remaining = Math.max(0, maxBytes - stdoutBytes);

          if (remaining > 0) {
            stdoutChunks.push(chunk.subarray(0, remaining));
            stdoutBytes += remaining;
          }

          truncated = true;
        }
      });

      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderrBytes + chunk.byteLength <= maxBytes) {
          stderrChunks.push(chunk);
          stderrBytes += chunk.byteLength;
        } else {
          truncated = true;
        }

        if (options.onStderrLine) {
          stderrLineBuffer += decoder.decode(chunk, { stream: true });
          const lines = stderrLineBuffer.split(/\r?\n/);

          stderrLineBuffer = lines.pop() ?? "";

          for (const line of lines) options.onStderrLine(line);
        }
      });

      const finish = (code: number): void => {
        if (timer !== undefined) clearTimeout(timer);

        if (options.signal !== undefined) options.signal.removeEventListener("abort", onAbort);

        if (options.onStderrLine) {
          stderrLineBuffer += decoder.decode();

          if (stderrLineBuffer.length > 0) options.onStderrLine(stderrLineBuffer);
        }

        resolve({
          exitCode: code,
          stdout: Buffer.concat(stdoutChunks).toString("utf8"),
          stderr: Buffer.concat(stderrChunks).toString("utf8"),
          timedOut,
          cancelled,
          truncated,
          pid,
        });
      };

      child.on("error", (error) => {
        stderrChunks.push(Buffer.from(error.message, "utf8"));
        finish(127);
      });

      child.on("close", (code, signal) => {
        const resolvedCode = code ?? (signal ? 128 : 1);

        finish(resolvedCode);
      });
    });

    return {
      pid,
      detached,
      killGroup: kill,
      result,
    };
  }

  public async run(argv: readonly string[], options: CommandOptions = {}): Promise<CommandResult> {
    return this.spawn(argv, options).result;
  }
}
