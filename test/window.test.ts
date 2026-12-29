import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StudioApp } from "../src/app/StudioApp.ts";

describe("Native WebView subprocess", () => {
  test("launches offscreen GTK/WebKit subprocess while server stays responsive", async () => {
    const hasDisplay = Boolean(process.env.WAYLAND_DISPLAY || process.env.DISPLAY);

    if (process.platform !== "linux" || !hasDisplay) {
      return;
    }

    const dataDir = mkdtempSync(join(tmpdir(), "studio-win-"));
    const app = new StudioApp({ port: 0, dataDir });

    try {
      const started = await app.start({ mode: "headless", port: 0, dataDir, entryArgv: [] });
      const origin = app.server.origin;
      const proc = Bun.spawn([process.execPath, join(import.meta.dir, "..", "src", "main.ts"), "__window"], {
        env: {
          ...process.env,
          KERPETEN_STUDIO_WINDOW_URL: started.url,
          KERPETEN_STUDIO_WINDOW_ORIGIN: origin,
          KERPETEN_STUDIO_WINDOW_TITLE: "Kerpeten Studio Test",
          KERPETEN_STUDIO_OFFSCREEN: "1",
          WEBKIT_DISABLE_DMABUF_RENDERER: "1",
        },
        stdout: "pipe",
        stderr: "pipe",
      });

      const reader = proc.stdout.getReader();
      const decoder = new TextDecoder();
      let output = "";
      let readySeen = false;
      const deadline = Date.now() + 8_000;

      let pending = reader.read();

      while (Date.now() < deadline) {
        const chunk = await Promise.race([pending, Bun.sleep(300).then(() => null)]);

        if (chunk === null) continue;

        pending = reader.read();

        if (chunk.value !== undefined) {
          output += decoder.decode(chunk.value, { stream: true });

          if (output.includes('"ready"') || output.includes('"loaded"')) {
            readySeen = true;
            break;
          }
        }

        if (chunk.done) break;
      }

      const healthRes = await fetch(`${origin}/`);

      expect(healthRes.status).toBe(200);

      proc.kill("SIGTERM");
      await proc.exited;
      const stderrText = await new Response(proc.stderr).text();

      if (
        output.includes('"unsupported"') ||
        output.includes('"no_display"') ||
        stderrText.toLowerCase().includes("display") ||
        stderrText.includes("gtk_init_check")
      ) {
        return;
      }

      expect(readySeen).toBe(true);
    } finally {
      await app.shutdown();
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 15_000);
});
