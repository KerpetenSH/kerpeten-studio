import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { SecretInfo } from "../shared/types/api.ts";

const SECRET_NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,127}$/;

const WELL_KNOWN_SECRETS: readonly string[] = [
  "OPENROUTER_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "LOCAL_API_KEY",
];

export class SecretStore {
  private readonly filePath: string;

  public constructor(filePath: string) {
    this.filePath = filePath;
  }

  public static isValidName(name: string): boolean {
    return SECRET_NAME_PATTERN.test(name);
  }

  public list(extraNames: readonly string[] = []): SecretInfo[] {
    const fileMap = this.readFile();
    const names = new Set<string>([...WELL_KNOWN_SECRETS, ...extraNames, ...Object.keys(fileMap)]);

    return [...names].sort().map((name) => {
      const envValue = process.env[name];

      if (envValue !== undefined && envValue !== "") {
        return { name, set: true, source: "env" };
      }

      const fileValue = fileMap[name];

      if (fileValue !== undefined && fileValue !== "") {
        return { name, set: true, source: "file" };
      }

      return { name, set: false, source: "unset" };
    });
  }

  public get(name: string): string | undefined {
    const envValue = process.env[name];

    if (envValue !== undefined && envValue !== "") return envValue;

    const fileMap = this.readFile();
    const fileValue = fileMap[name];

    return fileValue !== undefined && fileValue !== "" ? fileValue : undefined;
  }

  public set(name: string, value: string): void {
    if (!SecretStore.isValidName(name)) {
      throw new RangeError("secret variable name must be uppercase letters, digits and underscores");
    }

    const fileMap = this.readFile();

    fileMap[name] = value;
    this.writeFile(fileMap);
  }

  public delete(name: string): void {
    const fileMap = this.readFile();

    if (!(name in fileMap)) return;

    delete fileMap[name];
    this.writeFile(fileMap);
  }

  public resolvedEnv(): Record<string, string> {
    const fileMap = this.readFile();
    const result: Record<string, string> = {};

    for (const [key, value] of Object.entries(fileMap)) {
      if (value !== "" && (process.env[key] === undefined || process.env[key] === "")) {
        result[key] = value;
      }
    }

    return result;
  }

  public allSecretValues(): string[] {
    const values = new Set<string>();
    const fileMap = this.readFile();

    for (const value of Object.values(fileMap)) {
      if (value.length >= 4) values.add(value);
    }

    for (const [key, value] of Object.entries(process.env)) {
      if (
        value !== undefined &&
        value.length >= 4 &&
        (key.endsWith("_API_KEY") || key.endsWith("_TOKEN") || key.endsWith("_SECRET"))
      ) {
        values.add(value);
      }
    }

    return [...values];
  }

  private readFile(): Record<string, string> {
    if (!existsSync(this.filePath)) return {};

    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as unknown;

      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};

      const clean: Record<string, string> = {};

      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === "string") clean[key] = value;
      }

      return clean;
    } catch {
      return {};
    }
  }

  private writeFile(map: Record<string, string>): void {
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const tempPath = `${this.filePath}.${process.pid}.tmp`;

    writeFileSync(tempPath, `${JSON.stringify(map, null, 2)}\n`, { mode: 0o600 });
    renameSync(tempPath, this.filePath);
  }
}
