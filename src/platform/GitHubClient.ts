import type { CommandRunner } from "../process/CommandRunner.ts";
import type { MrCommit, ChangedFileStatus, DiscussionNote, DiscussionThread } from "../shared/types/api.ts";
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

const GH_ENV: Record<string, string | undefined> = {
  CLICOLOR_FORCE: undefined,
  GH_FORCE_TTY: undefined,
};

const STATS_QUERY = `query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 100, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { number headRefOid additions deletions changedFiles }
    }
  }
}`;

interface GhStatsAnswer {
  readonly data?: {
    readonly repository?: {
      readonly pullRequests?: {
        readonly pageInfo?: { readonly hasNextPage?: boolean; readonly endCursor?: string | null };
        readonly nodes?: readonly (GhStatsNode | null)[];
      };
    } | null;
  };
}

interface GhStatsNode {
  readonly number?: number;
  readonly headRefOid?: string;
  readonly additions?: number;
  readonly deletions?: number;
  readonly changedFiles?: number;
}

interface GhPull {
  readonly number: number;
  readonly title: string;
  readonly body?: string | null;
  readonly user?: { readonly login?: string } | null;
  readonly state: string;
  readonly merged?: boolean;
  readonly draft?: boolean;
  readonly head: { readonly ref: string; readonly sha: string };
  readonly base: { readonly ref: string; readonly sha: string };
  readonly html_url: string;
  readonly additions?: number;
  readonly deletions?: number;
  readonly changed_files?: number;
  readonly updated_at: string;
}

export class GitHubClient implements PlatformClient {
  private readonly runner: CommandRunner;

  public constructor(runner: CommandRunner) {
    this.runner = runner;
  }

  public async listOpen(target: PlatformRepoTarget): Promise<PlatformMergeRequest[]> {
    const raw = await this.apiGet(
      target.host,
      `repos/${target.path}/pulls?state=open&per_page=100`,
      ["--paginate", "--slurp"],
    );

    const pages = JSON.parse(raw) as unknown;

    if (!Array.isArray(pages)) throw new PlatformCallError("GitHub pull request list was not an array");

    const pulls: GhPull[] = [];

    for (const page of pages) {
      if (Array.isArray(page)) {
        for (const item of page) pulls.push(item as GhPull);
      } else if (page !== null && typeof page === "object") {
        pulls.push(page as GhPull);
      }
    }

    return pulls.map((pull) => this.toMergeRequest(pull));
  }

  public async listOpenStats(target: PlatformRepoTarget): Promise<ReadonlyMap<number, PlatformMergeRequestStats>> {
    const [owner = "", ...rest] = target.path.split("/");
    const name = rest.join("/");
    const stats = new Map<number, PlatformMergeRequestStats>();
    let cursor: string | null = null;

    do {
      const answer: GhStatsAnswer = await this.graphql(target.host, [
        "-f",
        `query=${STATS_QUERY}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `name=${name}`,
        ...(cursor === null ? [] : ["-f", `cursor=${cursor}`]),
      ]);
      const connection = answer.data?.repository?.pullRequests;

      if (connection === undefined || !Array.isArray(connection.nodes)) {
        throw new PlatformCallError("GitHub returned no repository data for the size query");
      }

      for (const node of connection.nodes) {
        if (
          typeof node?.number !== "number" ||
          typeof node.headRefOid !== "string" ||
          typeof node.additions !== "number" ||
          typeof node.deletions !== "number" ||
          typeof node.changedFiles !== "number"
        ) {
          continue;
        }

        stats.set(node.number, {
          headSha: node.headRefOid,
          baseSha: null,
          additions: node.additions,
          deletions: node.deletions,
          changedFiles: node.changedFiles,
        });
      }

      cursor = null;

      if (connection.pageInfo?.hasNextPage === true) {
        cursor = connection.pageInfo.endCursor ?? null;

        if (cursor === null || cursor === "") {
          throw new PlatformCallError("GitHub size query has a next page but no cursor");
        }
      }
    } while (cursor !== null);

    return stats;
  }

  public async getMergeRequest(target: PlatformRepoTarget, number: number): Promise<PlatformMergeRequest> {
    const raw = await this.apiGet(target.host, `repos/${target.path}/pulls/${number}`);
    const pull = JSON.parse(raw) as GhPull;

    return this.toMergeRequest(pull);
  }

  public async getCommits(target: PlatformRepoTarget, number: number): Promise<MrCommit[]> {
    const [owner, name] = target.path.split("/");
    const query = `query($owner:String!, $name:String!, $number:Int!, $cursor:String) {
      repository(owner:$owner, name:$name) {
        pullRequest(number:$number) {
          headRefOid
          commits(first:100, after:$cursor) {
            pageInfo { hasNextPage endCursor }
            nodes { commit { oid message committedDate url author { name }
              parents(first:100) { nodes { oid } pageInfo { hasNextPage } }
            } }
          }
        }
      }
    }`;
    type Commit = {
      oid: string; message: string; committedDate: string; url: string; author: { name: string } | null;
      parents: { nodes: { oid: string }[]; pageInfo: { hasNextPage: boolean } };
    };
    type Pull = { headRefOid: string; commits: {
      nodes: { commit: Commit }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null };
    } };
    const commits: MrCommit[] = [];
    let cursor: string | null = null;
    let head: string | undefined;

    do {
      const answer = await this.graphql<{ data?: { repository?: { pullRequest?: Pull } }; errors?: unknown[] }>(target.host, [
        "-f", `query=${query}`, "-f", `owner=${owner}`, "-f", `name=${name}`, "-F", `number=${number}`,
        ...(cursor ? ["-f", `cursor=${cursor}`] : []),
      ]);
      const pull: Pull | undefined = answer.data?.repository?.pullRequest;

      if (!pull || answer.errors?.length) throw new PlatformCallError("GitHub did not return the commit history");
      if (head && head !== pull.headRefOid) throw new PlatformCallError("PR changed while loading commits. Refresh and retry.");
      head = pull.headRefOid;

      for (const { commit } of pull.commits.nodes) {
        if (commit.parents.pageInfo.hasNextPage) throw new PlatformCallError("Incomplete merge parent list");
        commits.push({
          sha: commit.oid, message: commit.message, date: commit.committedDate, author: commit.author?.name ?? "Unknown",
          url: commit.url, parents: commit.parents.nodes.map((parent) => parent.oid),
        });
      }

      const page: Pull["commits"]["pageInfo"] = pull.commits.pageInfo;

      if (page.hasNextPage && (!page.endCursor || page.endCursor === cursor)) throw new PlatformCallError("Missing commit cursor");
      cursor = page.hasNextPage ? page.endCursor : null;
    } while (cursor);

    return commits;
  }

  public async getDiscussions(target: PlatformRepoTarget, number: number): Promise<DiscussionThread[]> {
    const [reviewCommentsRaw, issueCommentsRaw, reviewsRaw] = await Promise.all([
      this.apiGet(target.host, `repos/${target.path}/pulls/${number}/comments?per_page=100`, ["--paginate", "--slurp"]),
      this.apiGet(target.host, `repos/${target.path}/issues/${number}/comments?per_page=100`, [
        "--paginate",
        "--slurp",
      ]),
      this.apiGet(target.host, `repos/${target.path}/pulls/${number}/reviews?per_page=100`, ["--paginate", "--slurp"]),
    ]);

    const reviewComments = this.flattenPages<Record<string, unknown>>(reviewCommentsRaw);
    const issueComments = this.flattenPages<Record<string, unknown>>(issueCommentsRaw);
    const reviews = this.flattenPages<Record<string, unknown>>(reviewsRaw);

    const threads: DiscussionThread[] = [];
    const byRoot = new Map<string, DiscussionNote[]>();

    for (const raw of reviewComments) {
      const id = String(raw.id);
      const replyTo = raw.in_reply_to_id === undefined || raw.in_reply_to_id === null ? null : String(raw.in_reply_to_id);
      const line = typeof raw.line === "number" ? raw.line : typeof raw.original_line === "number" ? raw.original_line : null;
      const startLine =
        typeof raw.start_line === "number"
          ? raw.start_line
          : typeof raw.original_start_line === "number"
            ? raw.original_start_line
            : line;

      const note: DiscussionNote = {
        id,
        ref: `github:review_comment/${id}`,
        kind: "line",
        author: typeof (raw.user as { login?: unknown } | undefined)?.login === "string" ? (raw.user as { login: string }).login : null,
        body: typeof raw.body === "string" ? raw.body : "",
        file: typeof raw.path === "string" ? raw.path : null,
        startLine,
        endLine: line,
        createdAt: typeof raw.created_at === "string" ? raw.created_at : null,
        url: typeof raw.html_url === "string" ? raw.html_url : null,
      };

      const rootId = replyTo ?? id;
      const list = byRoot.get(rootId) ?? [];

      list.push(note);
      byRoot.set(rootId, list);
    }

    for (const [rootId, notes] of byRoot.entries()) {
      const first = notes[0];

      if (first === undefined) continue;

      threads.push({
        id: `gh-line-${rootId}`,
        kind: "line",
        file: first.file,
        startLine: first.startLine,
        endLine: first.endLine,
        resolved: null,
        notes,
      });
    }

    for (const raw of reviews) {
      const body = typeof raw.body === "string" ? raw.body.trim() : "";

      if (body === "") continue;

      const id = String(raw.id);

      threads.push({
        id: `gh-review-${id}`,
        kind: "general",
        file: null,
        startLine: null,
        endLine: null,
        resolved: null,
        notes: [
          {
            id,
            ref: `github:review/${id}`,
            kind: "general",
            author: typeof (raw.user as { login?: unknown } | undefined)?.login === "string" ? (raw.user as { login: string }).login : null,
            body,
            file: null,
            startLine: null,
            endLine: null,
            createdAt: typeof raw.submitted_at === "string" ? raw.submitted_at : null,
            url: typeof raw.html_url === "string" ? raw.html_url : null,
          },
        ],
      });
    }

    for (const raw of issueComments) {
      const id = String(raw.id);

      threads.push({
        id: `gh-issue-${id}`,
        kind: "general",
        file: null,
        startLine: null,
        endLine: null,
        resolved: null,
        notes: [
          {
            id,
            ref: `github:issue_comment/${id}`,
            kind: "general",
            author: typeof (raw.user as { login?: unknown } | undefined)?.login === "string" ? (raw.user as { login: string }).login : null,
            body: typeof raw.body === "string" ? raw.body : "",
            file: null,
            startLine: null,
            endLine: null,
            createdAt: typeof raw.created_at === "string" ? raw.created_at : null,
            url: typeof raw.html_url === "string" ? raw.html_url : null,
          },
        ],
      });
    }

    threads.sort((a, b) => {
      const timeA = a.notes[0]?.createdAt ?? "";
      const timeB = b.notes[0]?.createdAt ?? "";

      return timeB.localeCompare(timeA);
    });

    return threads;
  }

  public async getDiffFiles(target: PlatformRepoTarget, number: number): Promise<Map<string, PlatformDiffFile>> {
    const raw = await this.apiGet(target.host, `repos/${target.path}/pulls/${number}/files?per_page=100`, [
      "--paginate",
      "--slurp",
    ]);

    const files = this.flattenPages<Record<string, unknown>>(raw);
    const map = new Map<string, PlatformDiffFile>();

    for (const entry of files) {
      const filename = typeof entry.filename === "string" ? entry.filename : "";

      if (filename === "") continue;

      const patch = typeof entry.patch === "string" ? entry.patch : "";

      map.set(filename, {
        oldPath: typeof entry.previous_filename === "string" ? entry.previous_filename : filename,
        newPath: filename,
        diff: patch,
        collapsed: false,
        tooLarge: patch === "" && (typeof entry.changes === "number" ? entry.changes > 0 : false),
        status: this.toFileStatus(entry.status),
        additions: typeof entry.additions === "number" ? entry.additions : null,
        deletions: typeof entry.deletions === "number" ? entry.deletions : null,
        binary: false,
      });
    }

    return map;
  }

  public async postLineComment(
    target: PlatformRepoTarget,
    number: number,
    input: PlatformLineCommentInput,
  ): Promise<PlatformPostOutcome> {
    const payload: Record<string, unknown> = {
      body: input.body,
      commit_id: input.headSha,
      path: input.file,
      side: "RIGHT",
      line: input.endLine,
    };

    if (input.startLine < input.endLine) {
      payload.start_line = input.startLine;
      payload.start_side = "RIGHT";
    }

    const res = await this.runner.run(
      ["gh", "api", "--method", "POST", "--hostname", target.host, `repos/${target.path}/pulls/${number}/comments`, "--input", "-"],
      {
        stdin: JSON.stringify(payload),
        env: GH_ENV,
        timeoutMs: 60_000,
      },
    );

    if (res.timedOut) {
      return { state: "unknown", kind: "line", ref: null, url: null, error: "gh api timed out before answering" };
    }

    if (res.exitCode !== 0) {
      const message = res.stderr.trim() || res.stdout.trim() || `gh api exited with ${res.exitCode}`;

      return { state: "failed", kind: "line", ref: null, url: null, error: message };
    }

    try {
      const parsed = JSON.parse(res.stdout) as { id?: number; html_url?: string };

      if (typeof parsed.id !== "number") {
        return { state: "unknown", kind: "line", ref: null, url: null, error: "GitHub returned no comment id" };
      }

      return {
        state: "posted",
        kind: "line",
        ref: `github:review_comment/${parsed.id}`,
        url: typeof parsed.html_url === "string" ? parsed.html_url : null,
        error: null,
      };
    } catch {
      return { state: "unknown", kind: "line", ref: null, url: null, error: "GitHub response was not valid JSON" };
    }
  }

  public async postGeneralComment(
    target: PlatformRepoTarget,
    number: number,
    body: string,
  ): Promise<PlatformPostOutcome> {
    const res = await this.runner.run(
      ["gh", "api", "--method", "POST", "--hostname", target.host, `repos/${target.path}/issues/${number}/comments`, "--input", "-"],
      {
        stdin: JSON.stringify({ body }),
        env: GH_ENV,
        timeoutMs: 60_000,
      },
    );

    if (res.timedOut) {
      return { state: "unknown", kind: "general", ref: null, url: null, error: "gh api timed out before answering" };
    }

    if (res.exitCode !== 0) {
      const message = res.stderr.trim() || res.stdout.trim() || `gh api exited with ${res.exitCode}`;

      return { state: "failed", kind: "general", ref: null, url: null, error: message };
    }

    try {
      const parsed = JSON.parse(res.stdout) as { id?: number; html_url?: string };

      if (typeof parsed.id !== "number") {
        return { state: "unknown", kind: "general", ref: null, url: null, error: "GitHub returned no comment id" };
      }

      return {
        state: "posted",
        kind: "general",
        ref: `github:issue_comment/${parsed.id}`,
        url: typeof parsed.html_url === "string" ? parsed.html_url : null,
        error: null,
      };
    } catch {
      return { state: "unknown", kind: "general", ref: null, url: null, error: "GitHub response was not valid JSON" };
    }
  }

  public async account(host: string): Promise<string | null> {
    const res = await this.runner.run(["gh", "api", "--hostname", host, "user"], {
      env: GH_ENV,
      timeoutMs: 15_000,
    });

    if (res.exitCode !== 0) return null;

    try {
      const parsed = JSON.parse(res.stdout) as { login?: unknown };

      return typeof parsed.login === "string" ? parsed.login : null;
    } catch {
      return null;
    }
  }

  private async apiGet(host: string, endpoint: string, extraFlags: readonly string[] = []): Promise<string> {
    const res = await this.runner.run(["gh", "api", "--hostname", host, ...extraFlags, endpoint], {
      env: GH_ENV,
      timeoutMs: 120_000,
    });

    if (res.timedOut) throw new PlatformCallError(`gh api timed out for ${endpoint}`);

    if (res.truncated) throw new PlatformCallError(`The answer for ${endpoint} is larger than 20 MB`);

    if (res.exitCode !== 0) {
      const message = res.stderr.trim() || res.stdout.trim() || `gh api exited with ${res.exitCode}`;

      throw new PlatformCallError(message);
    }

    return res.stdout;
  }

  private async graphql<T>(host: string, fields: readonly string[]): Promise<T> {
    const res = await this.runner.run(["gh", "api", "--hostname", host, "graphql", ...fields], {
      env: GH_ENV,
      timeoutMs: 30_000,
    });

    if (res.timedOut) throw new PlatformCallError("gh api timed out for graphql");

    if (res.truncated) throw new PlatformCallError("The answer for graphql is larger than 20 MB");

    if (res.exitCode !== 0) {
      const message = res.stderr.trim() || res.stdout.trim() || `gh api exited with ${res.exitCode}`;

      throw new PlatformCallError(message);
    }

    try {
      return JSON.parse(res.stdout) as T;
    } catch {
      throw new PlatformCallError("GitHub GraphQL answer was not valid JSON");
    }
  }

  private toFileStatus(status: unknown): ChangedFileStatus {
    if (status === "added" || status === "renamed" || status === "copied") return status;

    return status === "removed" ? "deleted" : "modified";
  }

  private flattenPages<T>(raw: string): T[] {
    const parsed = JSON.parse(raw) as unknown;

    if (!Array.isArray(parsed)) return [];

    const out: T[] = [];

    for (const entry of parsed) {
      if (Array.isArray(entry)) {
        for (const item of entry) out.push(item as T);
      } else {
        out.push(entry as T);
      }
    }

    return out;
  }

  private toMergeRequest(pull: GhPull): PlatformMergeRequest {
    const state = pull.merged === true ? "merged" : pull.state === "open" ? "open" : "closed";

    return {
      number: pull.number,
      title: pull.title,
      description: pull.body ?? "",
      author: pull.user?.login ?? null,
      state,
      draft: pull.draft === true,
      sourceBranch: pull.head.ref,
      targetBranch: pull.base.ref,
      headSha: pull.head.sha,
      baseSha: pull.base.sha,
      startSha: pull.base.sha,
      webUrl: pull.html_url,
      additions: typeof pull.additions === "number" ? pull.additions : null,
      deletions: typeof pull.deletions === "number" ? pull.deletions : null,
      changedFiles: typeof pull.changed_files === "number" ? pull.changed_files : null,
      updatedAt: pull.updated_at,
    };
  }
}
