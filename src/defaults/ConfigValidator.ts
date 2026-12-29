import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandRunner } from "../process/CommandRunner.ts";
import type { KerpetenCli } from "../review/KerpetenCli.ts";
import type { SecretStore } from "../storage/SecretStore.ts";

export interface ConfigValidationResult {
  readonly valid: boolean;
  readonly schemaProblems: readonly string[];
  readonly setupProblems: readonly string[];
}

const SETUP_ERROR_HINTS = [
  "API_KEY",
  "ChatGPT",
  "sign in",
  "KERPETEN_TRUSTED_ENDPOINTS",
  "trusted",
  "token",
];

export class ConfigValidator {
  private readonly runner: CommandRunner;

  private readonly kerpeten: KerpetenCli;

  private readonly secrets: SecretStore;

  public constructor(runner: CommandRunner, kerpeten: KerpetenCli, secrets: SecretStore) {
    this.runner = runner;
    this.kerpeten = kerpeten;
    this.secrets = secrets;
  }

  public async validate(yamlText: string): Promise<ConfigValidationResult> {
    if (yamlText.trim() === "") {
      return { valid: false, schemaProblems: ["Configuration YAML must not be empty"], setupProblems: [] };
    }

    try {
      const parsed = Bun.YAML.parse(yamlText) as unknown;

      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return {
          valid: false,
          schemaProblems: ["Configuration must be a YAML mapping with models.reviewer and models.judge"],
          setupProblems: [],
        };
      }
    } catch (error) {
      return {
        valid: false,
        schemaProblems: [error instanceof Error ? error.message : String(error)],
        setupProblems: [],
      };
    }

    const cli = await this.kerpeten.resolve();

    if (!cli.ok || cli.argvPrefix === null) {
      return {
        valid: true,
        schemaProblems: [],
        setupProblems: [cli.problem ?? "Kerpeten 0.17.0+ not available for full CLI validation"],
      };
    }

    const tempDir = mkdtempSync(join(tmpdir(), "kerpeten-studio-validate-"));

    try {
      const gitEnv: Record<string, string | undefined> = {
        GIT_TERMINAL_PROMPT: "0",
        GIT_AUTHOR_NAME: "Kerpeten Studio",
        GIT_AUTHOR_EMAIL: "studio@local",
        GIT_COMMITTER_NAME: "Kerpeten Studio",
        GIT_COMMITTER_EMAIL: "studio@local",
      };

      writeFileSync(join(tempDir, ".kerpeten.yml"), yamlText, "utf8");
      await this.runner.run(["git", "init", "-q"], { cwd: tempDir, env: gitEnv, timeoutMs: 10_000 });
      await this.runner.run(["git", "add", ".kerpeten.yml"], { cwd: tempDir, env: gitEnv, timeoutMs: 10_000 });
      await this.runner.run(["git", "commit", "-q", "-m", "validate"], { cwd: tempDir, env: gitEnv, timeoutMs: 10_000 });

      const env: Record<string, string | undefined> = {
        ...this.secrets.resolvedEnv(),
        KERPETEN_LOG_LEVEL: "error",
      };

      const res = await this.runner.run(
        [...cli.argvPrefix, "review", "--dry-run", "--json", "--base", "HEAD"],
        { cwd: tempDir, env, timeoutMs: 30_000 },
      );

      if (res.exitCode === 0) {
        return { valid: true, schemaProblems: [], setupProblems: [] };
      }

      const rawLines = `${res.stderr}\n${res.stdout}`
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith("{") && !/^\d{4}-\d{2}-\d{2}T/.test(line));

      const schemaProblems: string[] = [];
      const setupProblems: string[] = [];

      for (const line of rawLines) {
        const isSetup = SETUP_ERROR_HINTS.some((hint) => line.toLowerCase().includes(hint.toLowerCase()));

        if (isSetup) setupProblems.push(line);
        else schemaProblems.push(line);
      }

      if (schemaProblems.length === 0 && setupProblems.length === 0) {
        schemaProblems.push(`Kerpeten validation exited with code ${res.exitCode}`);
      }

      return {
        valid: schemaProblems.length === 0,
        schemaProblems,
        setupProblems,
      };
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}
