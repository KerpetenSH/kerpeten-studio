#!/usr/bin/env bun
import { StudioApp } from "./app/StudioApp.ts";
import { runWindowSubprocess } from "./window/window-main.ts";

const USAGE = `Usage: kerpeten-studio [doctor] [options]

  doctor             check the tools Studio needs
  --browser          open in your browser instead of a window
  --headless         run the local server only
  --port <port>      port of the local server
  --data-dir <path>  folder for Studio's data
  --version          show the version
  --help             show this text
`;

interface CliArgs {
  readonly command: "serve" | "doctor" | "window" | "help" | "version";
  readonly mode: "window" | "browser" | "headless";
  readonly port: number;
  readonly dataDir?: string;
}

function parseArgs(argv: readonly string[]): CliArgs {
  if (argv[0] === "__window") {
    return { command: "window", mode: "window", port: 0 };
  }

  if (argv.includes("--help") || argv.includes("-h")) {
    return { command: "help", mode: "headless", port: 0 };
  }

  if (argv.includes("--version")) {
    return { command: "version", mode: "headless", port: 0 };
  }

  if (argv[0] === "doctor") {
    let dataDir: string | undefined;

    for (let i = 1; i < argv.length; i += 1) {
      if (argv[i] === "--data-dir" && argv[i + 1] !== undefined) {
        dataDir = argv[i + 1];
        i += 1;
      }
    }

    return { command: "doctor", mode: "headless", port: 0, dataDir };
  }

  let mode: "window" | "browser" | "headless" = "window";
  let port = 0;
  let dataDir: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--browser") {
      mode = "browser";
    } else if (arg === "--headless") {
      mode = "headless";
    } else if (arg === "--port" && argv[i + 1] !== undefined) {
      port = Number.parseInt(argv[i + 1]!, 10);
      i += 1;
    } else if (arg === "--data-dir" && argv[i + 1] !== undefined) {
      dataDir = argv[i + 1];
      i += 1;
    }
  }

  return {
    command: "serve",
    mode,
    port: Number.isFinite(port) && port >= 0 && port <= 65535 ? port : 0,
    dataDir,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.command === "window") {
    runWindowSubprocess();
  }

  if (args.command === "help") {
    process.stdout.write(USAGE);

    return;
  }

  if (args.command === "version") {
    process.stdout.write(`${StudioApp.VERSION}\n`);

    return;
  }

  const app = new StudioApp({ port: args.port, dataDir: args.dataDir });

  if (args.command === "doctor") {
    const status = await app.doctor.inspect();

    process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
    await app.shutdown();
    process.exit(status.problems.length === 0 ? 0 : 1);
  }

  const onSignal = (): void => {
    void app.shutdown().then(() => process.exit(0));
  };

  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  await app.start({
    mode: args.mode,
    port: args.port,
    dataDir: args.dataDir,
    entryArgv: [process.execPath, import.meta.path],
  });
}

if (import.meta.main) {
  await main();
}
