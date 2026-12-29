import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(dirname(import.meta.dir));
const uiDir = join(root, "src", "ui");
const distUi = join(root, "dist", "ui");

mkdirSync(join(distUi, "styles"), { recursive: true });

const uiBuild = await Bun.build({
  entrypoints: [join(uiDir, "main.ts")],
  outdir: distUi,
  naming: "app.js",
  target: "browser",
  format: "esm",
  minify: true,
});

if (!uiBuild.success) {
  for (const log of uiBuild.logs) console.error(log.message);

  process.exit(1);
}

copyFileSync(join(uiDir, "index.html"), join(distUi, "index.html"));
copyFileSync(join(uiDir, "favicon.svg"), join(distUi, "favicon.svg"));
copyFileSync(join(uiDir, "styles", "tokens.css"), join(distUi, "styles", "tokens.css"));
copyFileSync(join(uiDir, "styles", "studio.css"), join(distUi, "styles", "studio.css"));

console.log(`Built UI bundle into ${distUi}`);
