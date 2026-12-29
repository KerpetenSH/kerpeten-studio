import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(dirname(import.meta.dir));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
};

const deps = Object.keys(pkg.dependencies ?? {});

if (deps.length > 0) {
  console.error(`Zero-dependency check failed: dependencies has ${deps.join(", ")}`);
  process.exit(1);
}

function walkTs(dir: string): string[] {
  const out: string[] = [];

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);

    if (entry.isDirectory()) out.push(...walkTs(full));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }

  return out;
}

const tsFiles = [...walkTs(join(root, "src")), ...walkTs(join(root, "scripts"))];

if (existsSync(join(root, "test"))) {
  tsFiles.push(...walkTs(join(root, "test")));
}

const commentViolations: string[] = [];

for (const file of tsFiles) {
  const lines = readFileSync(file, "utf8").split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trim();

    if (trimmed.startsWith("//") || trimmed.startsWith("/*")) {
      commentViolations.push(`${file}:${i + 1}`);
    }
  }
}

if (commentViolations.length > 0) {
  console.error(`Comment check failed:\n${commentViolations.join("\n")}`);
  process.exit(1);
}

console.log(`Zero-dependency and code-comment checks passed across ${tsFiles.length} TypeScript files.`);
