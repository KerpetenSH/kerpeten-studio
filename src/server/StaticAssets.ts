import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
};

export interface BuiltAsset {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly contentType: string;
}

export class StaticAssets {
  private readonly files = new Map<string, BuiltAsset>();

  public async load(): Promise<void> {
    const projectRoot = resolve(dirname(import.meta.dir), "..");
    const uiDir = join(projectRoot, "src", "ui");
    const distDir = join(projectRoot, "dist", "ui");

    if (existsSync(join(uiDir, "main.ts"))) {
      await this.buildFromSource(uiDir);

      return;
    }

    if (existsSync(join(distDir, "index.html"))) {
      this.loadFromDirectory(distDir);

      return;
    }

    throw new Error("Could not locate Kerpeten Studio UI assets");
  }

  public get(pathname: string): BuiltAsset | null {
    const normalized = pathname === "/" ? "/index.html" : pathname;

    return this.files.get(normalized) ?? null;
  }

  private async buildFromSource(uiDir: string): Promise<void> {
    const indexHtml = new Uint8Array(readFileSync(join(uiDir, "index.html")));
    const tokensCss = new Uint8Array(readFileSync(join(uiDir, "styles", "tokens.css")));
    const studioCss = new Uint8Array(readFileSync(join(uiDir, "styles", "studio.css")));
    const faviconSvg = new Uint8Array(readFileSync(join(uiDir, "favicon.svg")));

    const buildResult = await Bun.build({
      entrypoints: [join(uiDir, "main.ts")],
      target: "browser",
      format: "esm",
      minify: false,
      sourcemap: "none",
    });

    if (!buildResult.success) {
      const messages = buildResult.logs.map((log) => log.message).join("\n");

      throw new Error(`Failed to bundle UI: ${messages}`);
    }

    const jsOutput = buildResult.outputs[0];

    if (jsOutput === undefined) {
      throw new Error("UI bundle produced no JavaScript output");
    }

    const jsBytes = new Uint8Array(await jsOutput.arrayBuffer());

    this.files.set("/index.html", { bytes: indexHtml, contentType: "text/html; charset=utf-8" });
    this.files.set("/app.js", { bytes: jsBytes, contentType: "application/javascript; charset=utf-8" });
    this.files.set("/styles/tokens.css", { bytes: tokensCss, contentType: "text/css; charset=utf-8" });
    this.files.set("/styles/studio.css", { bytes: studioCss, contentType: "text/css; charset=utf-8" });
    this.files.set("/favicon.svg", { bytes: faviconSvg, contentType: "image/svg+xml" });
  }

  private loadFromDirectory(dir: string): void {
    const paths = ["/index.html", "/app.js", "/styles/tokens.css", "/styles/studio.css", "/favicon.svg"];

    for (const rel of paths) {
      const full = join(dir, rel.slice(1));

      if (!existsSync(full)) continue;

      const ext = extname(full);

      this.files.set(rel, {
        bytes: new Uint8Array(readFileSync(full)),
        contentType: MIME_BY_EXT[ext] ?? "application/octet-stream",
      });
    }
  }
}
