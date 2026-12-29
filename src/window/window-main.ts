import { GtkWindowHost } from "./GtkWindowHost.ts";
import { WindowUnsupportedError } from "./WindowHost.ts";

export function runWindowSubprocess(): never {
  const url = process.env.KERPETEN_STUDIO_WINDOW_URL;
  const origin = process.env.KERPETEN_STUDIO_WINDOW_ORIGIN;
  const title = process.env.KERPETEN_STUDIO_WINDOW_TITLE ?? "Kerpeten Studio";
  const iconPath = process.env.KERPETEN_STUDIO_WINDOW_ICON ?? null;
  const offscreen = process.env.KERPETEN_STUDIO_OFFSCREEN === "1";

  if (!url || !origin) {
    process.stderr.write("Missing KERPETEN_STUDIO_WINDOW_URL or KERPETEN_STUDIO_WINDOW_ORIGIN\n");
    process.exit(2);
  }

  try {
    new GtkWindowHost().open({
      url,
      origin,
      title,
      width: 1380,
      height: 880,
      iconPath,
      offscreen,
      developerExtras: process.env.KERPETEN_STUDIO_DEVTOOLS === "1",
    });
    process.exit(0);
  } catch (error) {
    if (error instanceof WindowUnsupportedError) {
      process.stdout.write(`${JSON.stringify({ event: "unsupported", message: error.message })}\n`);
      process.exit(3);
    }

    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
