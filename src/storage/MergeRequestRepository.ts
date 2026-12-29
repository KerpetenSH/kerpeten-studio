import type { Database } from "bun:sqlite";
import type { ChangedFile, MergeRequestRecord, ReviewRunSummary } from "../shared/types/api.ts";

interface MergeRequestRow {
  readonly project_id: string;
  readonly number: number;
  readonly title: string;
  readonly description: string;
  readonly author: string | null;
  readonly state: "open" | "closed" | "merged";
  readonly draft: number;
  readonly source_branch: string;
  readonly target_branch: string;
  readonly head_sha: string;
  readonly base_sha: string | null;
  readonly web_url: string;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly changed_files: number | null;
  readonly details_head_sha: string | null;
  readonly platform_updated_at: string;
  readonly fetched_at: string;
}

export interface UpsertMergeRequestInput {
  readonly projectId: string;
  readonly number: number;
  readonly title: string;
  readonly description: string;
  readonly author: string | null;
  readonly state: "open" | "closed" | "merged";
  readonly draft: boolean;
  readonly sourceBranch: string;
  readonly targetBranch: string;
  readonly headSha: string;
  readonly baseSha: string | null;
  readonly webUrl: string;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly changedFiles: number | null;
  readonly detailsHeadSha: string | null;
  readonly platformUpdatedAt: string;
  readonly fetchedAt: string;
}

export interface MergeRequestListState {
  readonly fetchedAt: string;
  readonly sizeProblem: string | null;
}

export interface MergeRequestSizeInput {
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
}

export interface StoredMergeRequestChanges {
  readonly projectId: string;
  readonly number: number;
  readonly headSha: string;
  readonly baseSha: string | null;
  readonly targetBranch: string;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly changedFiles: number | null;
  readonly files: readonly ChangedFile[];
  readonly fetchedAt: string;
}

interface StoredChangesRow {
  readonly project_id: string;
  readonly number: number;
  readonly head_sha: string;
  readonly base_sha: string | null;
  readonly target_branch: string;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly changed_files: number | null;
  readonly files_json: string;
  readonly fetched_at: string;
}

const UPSERT_SQL = `INSERT INTO merge_requests (
  project_id, number, title, description, author, state, draft,
  source_branch, target_branch, head_sha, base_sha, web_url,
  additions, deletions, changed_files, details_head_sha, platform_updated_at, fetched_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(project_id, number) DO UPDATE SET
  title = excluded.title,
  description = excluded.description,
  author = excluded.author,
  state = excluded.state,
  draft = excluded.draft,
  source_branch = excluded.source_branch,
  target_branch = excluded.target_branch,
  head_sha = excluded.head_sha,
  base_sha = COALESCE(excluded.base_sha, merge_requests.base_sha),
  web_url = excluded.web_url,
  additions = CASE
    WHEN excluded.details_head_sha = excluded.head_sha THEN excluded.additions
    WHEN merge_requests.details_head_sha = excluded.head_sha THEN merge_requests.additions
    ELSE excluded.additions END,
  deletions = CASE
    WHEN excluded.details_head_sha = excluded.head_sha THEN excluded.deletions
    WHEN merge_requests.details_head_sha = excluded.head_sha THEN merge_requests.deletions
    ELSE excluded.deletions END,
  changed_files = CASE
    WHEN excluded.details_head_sha = excluded.head_sha THEN excluded.changed_files
    WHEN merge_requests.details_head_sha = excluded.head_sha THEN merge_requests.changed_files
    ELSE excluded.changed_files END,
  details_head_sha = CASE
    WHEN excluded.details_head_sha = excluded.head_sha THEN excluded.details_head_sha
    WHEN merge_requests.details_head_sha = excluded.head_sha THEN merge_requests.details_head_sha
    ELSE NULL END,
  platform_updated_at = excluded.platform_updated_at,
  fetched_at = excluded.fetched_at`;

export class MergeRequestRepository {
  private readonly db: Database;

  public constructor(db: Database) {
    this.db = db;
  }

  public replaceOpenForProject(
    projectId: string,
    items: readonly UpsertMergeRequestInput[],
    fetchedAt: string,
    sizeProblem: string | null,
  ): void {
    const openNumbers = new Set(items.map((item) => item.number));

    this.db.transaction(() => {
      for (const item of items) {
        this.upsertOne({ ...item, fetchedAt });
      }

      const existing = this.db
        .query<{ number: number }, [string]>("SELECT number FROM merge_requests WHERE project_id = ? AND state = 'open'")
        .all(projectId);

      const closeStmt = this.db.prepare(
        "UPDATE merge_requests SET state = 'closed', fetched_at = ? WHERE project_id = ? AND number = ?",
      );

      for (const row of existing) {
        if (!openNumbers.has(row.number)) closeStmt.run(fetchedAt, projectId, row.number);
      }

      this.db
        .prepare(
          `INSERT INTO merge_request_lists (project_id, fetched_at, size_problem) VALUES (?, ?, ?)
          ON CONFLICT(project_id) DO UPDATE SET
            fetched_at = excluded.fetched_at,
            size_problem = excluded.size_problem`,
        )
        .run(projectId, fetchedAt, sizeProblem);
    })();
  }

  public upsertOne(item: UpsertMergeRequestInput): void {
    this.db
      .query(UPSERT_SQL)
      .run(
        item.projectId,
        item.number,
        item.title,
        item.description,
        item.author,
        item.state,
        item.draft ? 1 : 0,
        item.sourceBranch,
        item.targetBranch,
        item.headSha,
        item.baseSha,
        item.webUrl,
        item.additions,
        item.deletions,
        item.changedFiles,
        item.detailsHeadSha,
        item.platformUpdatedAt,
        item.fetchedAt,
      );
  }

  public listState(projectId: string): MergeRequestListState | null {
    const row = this.db
      .query<{ fetched_at: string; size_problem: string | null }, [string]>(
        "SELECT fetched_at, size_problem FROM merge_request_lists WHERE project_id = ?",
      )
      .get(projectId);

    return row === null ? null : { fetchedAt: row.fetched_at, sizeProblem: row.size_problem };
  }

  public saveSize(projectId: string, number: number, headSha: string, size: MergeRequestSizeInput): void {
    this.db
      .prepare(
        `UPDATE merge_requests SET additions = ?, deletions = ?, changed_files = ?, details_head_sha = ?
        WHERE project_id = ? AND number = ? AND head_sha = ?`,
      )
      .run(size.additions, size.deletions, size.changedFiles, headSha, projectId, number, headSha);
  }

  public listOpenForProject(
    projectId: string,
    latestRunLookup: (projectId: string, mrNumber: number) => ReviewRunSummary | null,
  ): MergeRequestRecord[] {
    const rows = this.db
      .query<MergeRequestRow, [string]>(
        "SELECT * FROM merge_requests WHERE project_id = ? AND state = 'open' ORDER BY platform_updated_at DESC",
      )
      .all(projectId);

    return rows.map((row) => this.toRecord(row, latestRunLookup(row.project_id, row.number)));
  }

  public listAllOpen(
    latestRunLookup: (projectId: string, mrNumber: number) => ReviewRunSummary | null,
  ): MergeRequestRecord[] {
    const rows = this.db
      .query<MergeRequestRow, []>(
        `SELECT mr.* FROM merge_requests mr
         JOIN projects p ON p.id = mr.project_id
         WHERE mr.state = 'open' AND p.hidden = 0 AND p.missing = 0
         ORDER BY mr.platform_updated_at DESC`,
      )
      .all();

    return rows.map((row) => this.toRecord(row, latestRunLookup(row.project_id, row.number)));
  }

  public viewedFiles(projectId: string, number: number, head: string): string[] {
    return this.db.query<{ path: string }, [string, number, string]>(
      "SELECT path FROM viewed_files WHERE project_id = ? AND number = ? AND head_sha = ?",
    ).all(projectId, number, head).map((row) => row.path);
  }

  public markViewed(projectId: string, number: number, head: string, path: string, viewed: boolean): void {
    if (viewed) {
      this.db.run("INSERT OR REPLACE INTO viewed_files (project_id, number, head_sha, path) VALUES (?, ?, ?, ?)",
        [projectId, number, head, path]);
    } else {
      this.db.run("DELETE FROM viewed_files WHERE project_id = ? AND number = ? AND head_sha = ? AND path = ?",
        [projectId, number, head, path]);
    }
  }

  public getCachedChanges(projectId: string, number: number): StoredMergeRequestChanges | null {
    const row = this.db
      .query<StoredChangesRow, [string, number]>(
        "SELECT * FROM merge_request_changes WHERE project_id = ? AND number = ?",
      )
      .get(projectId, number);

    if (row === null) return null;

    try {
      const files = JSON.parse(row.files_json) as ChangedFile[];

      if (!Array.isArray(files)) return null;

      return {
        projectId: row.project_id,
        number: row.number,
        headSha: row.head_sha,
        baseSha: row.base_sha,
        targetBranch: row.target_branch,
        additions: row.additions,
        deletions: row.deletions,
        changedFiles: row.changed_files,
        files,
        fetchedAt: row.fetched_at,
      };
    } catch {
      return null;
    }
  }

  public saveCachedChanges(entry: StoredMergeRequestChanges, maxEntries = 50): void {
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO merge_request_changes (
            project_id, number, head_sha, base_sha, target_branch,
            additions, deletions, changed_files, files_json, fetched_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(project_id, number) DO UPDATE SET
            head_sha = excluded.head_sha,
            base_sha = excluded.base_sha,
            target_branch = excluded.target_branch,
            additions = excluded.additions,
            deletions = excluded.deletions,
            changed_files = excluded.changed_files,
            files_json = excluded.files_json,
            fetched_at = excluded.fetched_at`,
        )
        .run(
          entry.projectId,
          entry.number,
          entry.headSha,
          entry.baseSha,
          entry.targetBranch,
          entry.additions,
          entry.deletions,
          entry.changedFiles,
          JSON.stringify(entry.files),
          entry.fetchedAt,
        );

      this.db
        .prepare(
          `DELETE FROM merge_request_changes
           WHERE (project_id, number) IN (
             SELECT project_id, number FROM merge_request_changes
             ORDER BY fetched_at DESC LIMIT -1 OFFSET ?
           )`,
        )
        .run(maxEntries);
    })();
  }

  public getOne(
    projectId: string,
    number: number,
    latestRunLookup: (projectId: string, mrNumber: number) => ReviewRunSummary | null,
  ): MergeRequestRecord | null {
    const row = this.db
      .query<MergeRequestRow, [string, number]>(
        "SELECT * FROM merge_requests WHERE project_id = ? AND number = ?",
      )
      .get(projectId, number);

    return row === null ? null : this.toRecord(row, latestRunLookup(row.project_id, row.number));
  }

  private toRecord(row: MergeRequestRow, latestRun: ReviewRunSummary | null): MergeRequestRecord {
    return {
      projectId: row.project_id,
      number: row.number,
      title: row.title,
      description: row.description,
      author: row.author,
      state: row.state,
      draft: row.draft === 1,
      sourceBranch: row.source_branch,
      targetBranch: row.target_branch,
      headSha: row.head_sha,
      baseSha: row.base_sha,
      webUrl: row.web_url,
      additions: row.additions,
      deletions: row.deletions,
      changedFiles: row.changed_files,
      detailsHeadSha: row.details_head_sha,
      platformUpdatedAt: row.platform_updated_at,
      fetchedAt: row.fetched_at,
      latestRun,
    };
  }
}
