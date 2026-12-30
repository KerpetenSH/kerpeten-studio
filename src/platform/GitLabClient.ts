import type { CommandRunner } from "../process/CommandRunner.ts";
import { UnifiedDiff } from "../shared/diff/UnifiedDiff.ts";
import type { MrCommit, ChangedFileStatus, DiscussionNote, DiscussionThread } from "../shared/types/api.ts";
import { GitLabDiffLines } from "./GitLabDiffLines.ts";
import {
  PlatformCallError,
  type PlatformClient,
  type PlatformDiffFile,
  type PlatformLineCommentInput,
  type PlatformMergeRequest,
  type PlatformMergeRequestStats,
  type PlatformPostOutcome,
  type PlatformRepoTarget,
} from "./PlatformClient.ts";

const GLAB_ENV: Record<string, string | undefined> = {
  GLAB_COLOR: "never",
  GLAB_CHECK_UPDATE: "false",
};

const JSON_FROM_STDIN: readonly string[] = ["--header", "Content-Type: application/json", "--input", "-"];

const STATS_QUERY = `query($path: ID!, $cursor: String) {
  project(fullPath: $path) {
    mergeRequests(state: opened, first: 100, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        iid
        diffHeadSha
        diffRefs { baseSha startSha }
        diffStatsSummary { additions deletions fileCount }
      }
    }
  }
}`;

interface GlabStatsAnswer {
  readonly data?: {
    readonly project?: {
      readonly mergeRequests?: {
        readonly pageInfo?: { readonly hasNextPage?: boolean; readonly endCursor?: string | null };
        readonly nodes?: readonly (GlabStatsNode | null)[];
      };
    } | null;
  };
}

interface GlabStatsNode {
  readonly iid?: string;
  readonly diffHeadSha?: string | null;
  readonly diffRefs?: { readonly baseSha?: string | null; readonly startSha?: string | null } | null;
  readonly diffStatsSummary?: {
    readonly additions?: number;
    readonly deletions?: number;
    readonly fileCount?: number;
  } | null;
}

interface GlabMr {
  readonly iid: number;
  readonly title: string;
  readonly description?: string | null;
  readonly author?: { readonly username?: string } | null;
  readonly state: string;
  readonly draft?: boolean;
  readonly work_in_progress?: boolean;
  readonly source_branch: string;
  readonly target_branch: string;
  readonly sha?: string | null;
  readonly diff_refs?: {
    readonly base_sha?: string | null;
    readonly start_sha?: string | null;
    readonly head_sha?: string | null;
  } | null;
  readonly web_url: string;
  readonly changes_count?: string | number | null;
  readonly updated_at: string;
}

export class GitLabClient implements PlatformClient {
  private readonly runner: CommandRunner;

  public constructor(runner: CommandRunner) {
    this.runner = runner;
  }

  public async listOpen(target: PlatformRepoTarget): Promise<PlatformMergeRequest[]> {
    const encoded = encodeURIComponent(target.path);
    const raw = await this.apiGet(
      target.host,
      `projects/${encoded}/merge_requests?state=opened&per_page=100`,
      ["--paginate", "--output", "ndjson"],
    );

    const items = this.parseNdjsonOrJson<GlabMr>(raw);

    return items.map((mr) => this.toMergeRequest(mr));
  }

  public async listOpenStats(target: PlatformRepoTarget): Promise<ReadonlyMap<number, PlatformMergeRequestStats>> {
    const stats = new Map<number, PlatformMergeRequestStats>();
    let cursor: string | null = null;

    do {
      const answer: GlabStatsAnswer = await this.graphql(target.host, [
        "-f",
        `query=${STATS_QUERY}`,
        "-f",
        `path=${target.path}`,
        ...(cursor === null ? [] : ["-f", `cursor=${cursor}`]),
      ]);
      const connection = answer.data?.project?.mergeRequests;

      if (connection === undefined || !Array.isArray(connection.nodes)) {
        throw new PlatformCallError("GitLab returned no project data for the size query");
      }

      for (const node of connection.nodes) {
        const summary = node?.diffStatsSummary;

        if (
          typeof node?.diffHeadSha !== "string" ||
          typeof summary?.additions !== "number" ||
          typeof summary.deletions !== "number" ||
          typeof summary.fileCount !== "number"
        ) {
          continue;
        }

        if (typeof node.iid !== "string" || !/^[1-9][0-9]*$/.test(node.iid)) {
          throw new PlatformCallError(`GitLab size query returned an invalid iid: ${String(node.iid)}`);
        }

        stats.set(Number(node.iid), {
          headSha: node.diffHeadSha,
          baseSha: node.diffRefs?.startSha ?? node.diffRefs?.baseSha ?? null,
          additions: summary.additions,
          deletions: summary.deletions,
          changedFiles: summary.fileCount,
        });
      }

      cursor = null;

      if (connection.pageInfo?.hasNextPage === true) {
        cursor = connection.pageInfo.endCursor ?? null;

        if (cursor === null || cursor === "") {
          throw new PlatformCallError("GitLab size query has a next page but no cursor");
        }
      }
    } while (cursor !== null);

    return stats;
  }

  public async getMergeRequest(target: PlatformRepoTarget, number: number): Promise<PlatformMergeRequest> {
    const encoded = encodeURIComponent(target.path);
    const raw = await this.apiGet(target.host, `projects/${encoded}/merge_requests/${number}`);
    const mr = JSON.parse(raw) as GlabMr;

    return this.toMergeRequest(mr);
  }

  public async getCommits(target: PlatformRepoTarget, number: number): Promise<MrCommit[]> {
    const raw = await this.apiGet(target.host,
      `projects/${encodeURIComponent(target.path)}/merge_requests/${number}/commits?per_page=100`,
      ["--paginate", "--output", "ndjson"]);
    const entries = this.parseNdjsonOrJson<{
      id: string; message: string; author_name: string; committed_date: string; web_url: string; parent_ids: string[];
    }>(raw);

    return entries.reverse().map((entry) => ({
      sha: entry.id, message: entry.message, date: entry.committed_date, author: entry.author_name,
      url: entry.web_url, parents: entry.parent_ids,
    }));
  }

  public async getDiscussions(target: PlatformRepoTarget, number: number): Promise<DiscussionThread[]> {
    const encoded = encodeURIComponent(target.path);
    const raw = await this.apiGet(
      target.host,
      `projects/${encoded}/merge_requests/${number}/discussions?per_page=100`,
      ["--paginate", "--output", "ndjson"],
    );

    const discussions = this.parseNdjsonOrJson<Record<string, unknown>>(raw);
    const threads: DiscussionThread[] = [];

    for (const discussion of discussions) {
      const notesRaw = Array.isArray(discussion.notes) ? (discussion.notes as Record<string, unknown>[]) : [];
      const userNotes = notesRaw.filter((note) => note.system !== true);

      if (userNotes.length === 0) continue;

      const notes: DiscussionNote[] = userNotes.map((note) => {
        const position = note.position as Record<string, unknown> | null | undefined;
        const hasPos = position !== null && position !== undefined && typeof position === "object";
        const newLine = hasPos && typeof position.new_line === "number" ? position.new_line : null;
        const range = hasPos ? (position.line_range as { start?: { new_line?: number }; end?: { new_line?: number } } | null | undefined) : null;
        const startLine = typeof range?.start?.new_line === "number" ? range.start.new_line : newLine;
        const endLine = typeof range?.end?.new_line === "number" ? range.end.new_line : newLine;
        const id = String(note.id);

        return {
          id,
          ref: `gitlab:note/${id}`,
          kind: hasPos ? "line" : "general",
          author:
            typeof (note.author as { username?: unknown } | undefined)?.username === "string"
              ? (note.author as { username: string }).username
              : null,
          body: typeof note.body === "string" ? note.body : "",
          file:
            hasPos && typeof position.new_path === "string"
              ? position.new_path
              : hasPos && typeof position.old_path === "string"
                ? position.old_path
                : null,
          startLine,
          endLine,
          createdAt: typeof note.created_at === "string" ? note.created_at : null,
          url: null,
        };
      });

      const first = notes[0]!;
      const resolvedValues = userNotes
        .filter((note) => note.resolvable === true)
        .map((note) => note.resolved === true);

      threads.push({
        id: String(discussion.id ?? first.id),
        kind: first.kind,
        file: first.file,
        startLine: first.startLine,
        endLine: first.endLine,
        resolved: resolvedValues.length > 0 ? resolvedValues.every(Boolean) : null,
        notes,
      });
    }

    threads.sort((a, b) => (b.notes[0]?.createdAt ?? "").localeCompare(a.notes[0]?.createdAt ?? ""));

    return threads;
  }

  public async getDiffFiles(target: PlatformRepoTarget, number: number): Promise<Map<string, PlatformDiffFile>> {
    const encoded = encodeURIComponent(target.path);
    const raw = await this.apiGet(
      target.host,
      `projects/${encoded}/merge_requests/${number}/diffs?per_page=100`,
      ["--paginate", "--output", "ndjson"],
    );

    const diffs = this.parseNdjsonOrJson<Record<string, unknown>>(raw);
    const map = new Map<string, PlatformDiffFile>();

    for (const entry of diffs) {
      const newPath = typeof entry.new_path === "string" ? entry.new_path : "";

      if (newPath === "") continue;

      const diff = typeof entry.diff === "string" ? entry.diff : "";
      const collapsed = entry.collapsed === true;
      const tooLarge = entry.too_large === true;
      const binary = diff.startsWith("Binary files ");
      const counts = collapsed || tooLarge ? null : binary ? { additions: 0, deletions: 0 } : new UnifiedDiff(diff);

      map.set(newPath, {
        oldPath: typeof entry.old_path === "string" ? entry.old_path : newPath,
        newPath,
        diff,
        collapsed,
        tooLarge,
        status: this.toFileStatus(entry),
        additions: counts?.additions ?? null,
        deletions: counts?.deletions ?? null,
        binary,
      });
    }

    return map;
  }

  public async postLineComment(
    target: PlatformRepoTarget,
    number: number,
    input: PlatformLineCommentInput,
  ): Promise<PlatformPostOutcome> {
    const encoded = encodeURIComponent(target.path);
    const mrRaw = await this.apiGet(target.host, `projects/${encoded}/merge_requests/${number}`);
    const mr = JSON.parse(mrRaw) as GlabMr;
    const refs = mr.diff_refs;

    if (!refs?.base_sha || !refs.start_sha || !refs.head_sha) {
      return { state: "failed", kind: "line", ref: null, url: null, error: "GitLab merge request has no diff_refs" };
    }

    const diffs = await this.getDiffFiles(target, number);
    const fileDiff = diffs.get(input.file);

    if (fileDiff === undefined || fileDiff.collapsed || fileDiff.tooLarge) {
      return {
        state: "failed",
        kind: "line",
        ref: null,
        url: null,
        error: "File diff is collapsed, too large, or missing on GitLab",
      };
    }

    const lines = new GitLabDiffLines(fileDiff.diff);
    const first = lines.at(input.startLine);
    const last = lines.at(input.endLine);

    if (first === undefined || last === undefined) {
      return {
        state: "failed",
        kind: "line",
        ref: null,
        url: null,
        error: `Lines ${input.startLine}-${input.endLine} are outside GitLab diff hunks`,
      };
    }

    const position: Record<string, unknown> = {
      position_type: "text",
      base_sha: refs.base_sha,
      start_sha: refs.start_sha,
      head_sha: refs.head_sha,
      old_path: fileDiff.oldPath,
      new_path: fileDiff.newPath,
      new_line: input.endLine,
    };

    if (last.kind === "unchanged" && last.oldLine !== undefined) {
      position.old_line = last.oldLine;
    }

    if (input.startLine < input.endLine) {
      position.line_range = {
        start:
          first.kind === "added"
            ? { type: "new", new_line: input.startLine }
            : { old_line: first.oldLine, new_line: input.startLine },
        end:
          last.kind === "added"
            ? { type: "new", new_line: input.endLine }
            : { old_line: last.oldLine, new_line: input.endLine },
      };
    }

    const res = await this.runner.run(
      [
        "glab",
        "api",
        "--method",
        "POST",
        "--hostname",
        target.host,
        `projects/${encoded}/merge_requests/${number}/discussions`,
        ...JSON_FROM_STDIN,
      ],
      {
        stdin: JSON.stringify({ body: input.body, position }),
        env: GLAB_ENV,
        timeoutMs: 60_000,
      },
    );

    if (res.timedOut) {
      return { state: "unknown", kind: "line", ref: null, url: null, error: "glab api timed out before answering" };
    }

    if (res.exitCode !== 0) {
      const message = res.stderr.trim() || res.stdout.trim() || `glab api exited with ${res.exitCode}`;

      return { state: "failed", kind: "line", ref: null, url: null, error: message };
    }

    try {
      const parsed = JSON.parse(res.stdout) as { notes?: { id?: number; position?: unknown }[] };
      const note = parsed.notes?.[0];

      if (typeof note?.id !== "number") {
        return { state: "unknown", kind: "line", ref: null, url: null, error: "GitLab returned no note id" };
      }

      const hasPosition = note.position !== null && note.position !== undefined;

      return {
        state: "posted",
        kind: hasPosition ? "line" : "general",
        ref: `gitlab:note/${note.id}`,
        url: `${mr.web_url}#note_${note.id}`,
        error: null,
      };
    } catch {
      return { state: "unknown", kind: "line", ref: null, url: null, error: "GitLab response was not valid JSON" };
    }
  }

  public async postGeneralComment(
    target: PlatformRepoTarget,
    number: number,
    body: string,
  ): Promise<PlatformPostOutcome> {
    const encoded = encodeURIComponent(target.path);
    const res = await this.runner.run(
      [
        "glab",
        "api",
        "--method",
        "POST",
        "--hostname",
        target.host,
        `projects/${encoded}/merge_requests/${number}/notes`,
        ...JSON_FROM_STDIN,
      ],
      {
        stdin: JSON.stringify({ body }),
        env: GLAB_ENV,
        timeoutMs: 60_000,
      },
    );

    if (res.timedOut) {
      return { state: "unknown", kind: "general", ref: null, url: null, error: "glab api timed out before answering" };
    }

    if (res.exitCode !== 0) {
      const message = res.stderr.trim() || res.stdout.trim() || `glab api exited with ${res.exitCode}`;

      return { state: "failed", kind: "general", ref: null, url: null, error: message };
    }

    try {
      const parsed = JSON.parse(res.stdout) as { id?: number };

      if (typeof parsed.id !== "number") {
        return { state: "unknown", kind: "general", ref: null, url: null, error: "GitLab returned no note id" };
      }

      return {
        state: "posted",
        kind: "general",
        ref: `gitlab:note/${parsed.id}`,
        url: `https://${target.host}/${target.path}/-/merge_requests/${number}#note_${parsed.id}`,
        error: null,
      };
    } catch {
      return { state: "unknown", kind: "general", ref: null, url: null, error: "GitLab response was not valid JSON" };
    }
  }

  public async account(host: string): Promise<string | null> {
    const res = await this.runner.run(["glab", "api", "--hostname", host, "user"], {
      env: GLAB_ENV,
      timeoutMs: 15_000,
    });

    if (res.exitCode !== 0) return null;

    try {
      const parsed = JSON.parse(res.stdout) as { username?: unknown };

      return typeof parsed.username === "string" ? parsed.username : null;
    } catch {
      return null;
    }
  }

  private async apiGet(host: string, endpoint: string, extraFlags: readonly string[] = []): Promise<string> {
    const res = await this.runner.run(["glab", "api", "--hostname", host, ...extraFlags, endpoint], {
      env: GLAB_ENV,
      timeoutMs: 120_000,
    });

    if (res.timedOut) throw new PlatformCallError(`glab api timed out for ${endpoint}`);

    if (res.truncated) throw new PlatformCallError(`The answer for ${endpoint} is larger than 20 MB`);

    if (res.exitCode !== 0) {
      const message = res.stderr.trim() || res.stdout.trim() || `glab api exited with ${res.exitCode}`;

      throw new PlatformCallError(message);
    }

    return res.stdout;
  }

  private async graphql<T>(host: string, fields: readonly string[]): Promise<T> {
    const res = await this.runner.run(["glab", "api", "--hostname", host, "graphql", ...fields], {
      env: GLAB_ENV,
      timeoutMs: 30_000,
    });

    if (res.timedOut) throw new PlatformCallError("glab api timed out for graphql");

    if (res.truncated) throw new PlatformCallError("The answer for graphql is larger than 20 MB");

    if (res.exitCode !== 0) {
      const message = res.stderr.trim() || res.stdout.trim() || `glab api exited with ${res.exitCode}`;

      throw new PlatformCallError(message);
    }

    try {
      return JSON.parse(res.stdout) as T;
    } catch {
      throw new PlatformCallError("GitLab GraphQL answer was not valid JSON");
    }
  }

  private toFileStatus(entry: Record<string, unknown>): ChangedFileStatus {
    if (entry.new_file === true) return "added";

    if (entry.deleted_file === true) return "deleted";

    return entry.renamed_file === true ? "renamed" : "modified";
  }

  private parseNdjsonOrJson<T>(raw: string): T[] {
    const trimmed = raw.trim();

    if (trimmed === "") return [];

    if (trimmed.startsWith("[")) {
      try {
        const arr = JSON.parse(trimmed) as unknown;

        if (Array.isArray(arr)) return arr as T[];
      } catch {
        return [];
      }
    }

    const out: T[] = [];

    for (const line of trimmed.split(/\r?\n/)) {
      const cleaned = line.trim();

      if (cleaned === "") continue;

      const parsed = JSON.parse(cleaned) as unknown;

      if (Array.isArray(parsed)) {
        for (const item of parsed) out.push(item as T);
      } else {
        out.push(parsed as T);
      }
    }

    return out;
  }

  private toMergeRequest(mr: GlabMr): PlatformMergeRequest {
    const state = mr.state === "opened" ? "open" : mr.state === "merged" ? "merged" : "closed";
    const changed =
      typeof mr.changes_count === "number"
        ? mr.changes_count
        : typeof mr.changes_count === "string" && /^\d+$/.test(mr.changes_count)
          ? Number.parseInt(mr.changes_count, 10)
          : null;

    return {
      number: mr.iid,
      title: mr.title,
      description: mr.description ?? "",
      author: mr.author?.username ?? null,
      state,
      draft: mr.draft === true || mr.work_in_progress === true,
      sourceBranch: mr.source_branch,
      targetBranch: mr.target_branch,
      headSha: mr.sha ?? mr.diff_refs?.head_sha ?? "",
      baseSha: mr.diff_refs?.start_sha ?? mr.diff_refs?.base_sha ?? null,
      startSha: mr.diff_refs?.start_sha ?? null,
      webUrl: mr.web_url,
      additions: null,
      deletions: null,
      changedFiles: changed,
      updatedAt: mr.updated_at,
    };
  }
}
