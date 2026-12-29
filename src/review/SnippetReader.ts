import type { CommandRunner } from "../process/CommandRunner.ts";
import { GitLabDiffLines } from "../platform/GitLabDiffLines.ts";
import type { Snippet, SnippetLine } from "../shared/types/api.ts";

const SHA_PATTERN = /^[0-9a-f]{40}$/i;

const GIT_CLEAN_ENV: Record<string, string | undefined> = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_NO_REPLACE_OBJECTS: undefined,
};

export class SnippetReader {
  private static readonly MAX_SNIPPET_LINES = 400;

  private readonly runner: CommandRunner;

  public constructor(runner: CommandRunner) {
    this.runner = runner;
  }

  public async read(input: {
    readonly repoDir: string;
    readonly baseSha: string | null;
    readonly headSha: string;
    readonly file: string;
    readonly startLine: number;
    readonly endLine: number;
    readonly contextLines?: number;
  }): Promise<Snippet | null> {
    if (!SHA_PATTERN.test(input.headSha)) return null;

    const normalizedPath = input.file.replace(/^\/+/, "");

    if (normalizedPath === "" || normalizedPath.includes("..") || normalizedPath.includes("\0")) {
      return null;
    }

    const treeCheck = await this.git(input.repoDir, ["ls-tree", "--name-only", input.headSha, "--", normalizedPath]);

    if (treeCheck.exitCode !== 0 || treeCheck.stdout.trim() !== normalizedPath) {
      return null;
    }

    const blobRes = await this.git(input.repoDir, ["cat-file", "-p", "--end-of-options", `${input.headSha}:${normalizedPath}`]);

    if (blobRes.exitCode !== 0) return null;

    const allLines = blobRes.stdout.split(/\r?\n/);
    const padding = input.contextLines ?? 6;
    const clampedStart = Math.max(1, input.startLine - padding);
    const maxEnd = clampedStart + SnippetReader.MAX_SNIPPET_LINES - 1;
    const requestedEnd = Math.min(allLines.length, Math.max(input.endLine, input.startLine) + padding);
    const truncated = requestedEnd > maxEnd;
    const clampedEnd = Math.min(requestedEnd, maxEnd);

    const addedLines = new Set<number>();

    if (input.baseSha !== null && SHA_PATTERN.test(input.baseSha)) {
      const diffRes = await this.git(input.repoDir, [
        "diff",
        "-U0",
        `${input.baseSha}...${input.headSha}`,
        "--",
        normalizedPath,
      ]);

      if (diffRes.exitCode === 0 && diffRes.stdout.trim() !== "") {
        for (const added of new GitLabDiffLines(diffRes.stdout).allAddedLines()) {
          addedLines.add(added);
        }
      }
    }

    const lines: SnippetLine[] = [];

    for (let lineNo = clampedStart; lineNo <= clampedEnd; lineNo += 1) {
      lines.push({
        number: lineNo,
        text: allLines[lineNo - 1] ?? "",
        change: addedLines.has(lineNo) ? "added" : "context",
      });
    }

    return {
      file: normalizedPath,
      headSha: input.headSha,
      firstLine: clampedStart,
      lines,
      truncated,
    };
  }

  private async git(cwd: string, args: readonly string[]) {
    return this.runner.run(["git", "-c", "core.hooksPath=/dev/null", ...args], {
      cwd,
      env: GIT_CLEAN_ENV,
      timeoutMs: 15_000,
    });
  }
}
