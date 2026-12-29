import type { Database } from "bun:sqlite";
import type { PostedComment } from "../shared/types/api.ts";

interface PostedCommentRow {
  readonly id: string;
  readonly request_id: string;
  readonly project_id: string;
  readonly mr_number: number;
  readonly run_id: string | null;
  readonly finding_id: string | null;
  readonly fingerprint: string | null;
  readonly kind: "line" | "general";
  readonly source: "finding" | "edited" | "custom" | "general";
  readonly body: string;
  readonly file: string | null;
  readonly start_line: number | null;
  readonly end_line: number | null;
  readonly head_sha: string;
  readonly state: "sending" | "posted" | "failed" | "unknown";
  readonly platform_ref: string | null;
  readonly url: string | null;
  readonly error: string | null;
  readonly created_at: string;
  readonly posted_at: string | null;
}

export interface CreatePostedCommentInput {
  readonly requestId: string;
  readonly projectId: string;
  readonly mrNumber: number;
  readonly runId: string | null;
  readonly findingId: string | null;
  readonly fingerprint: string | null;
  readonly kind: "line" | "general";
  readonly source: "finding" | "edited" | "custom" | "general";
  readonly body: string;
  readonly file: string | null;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly headSha: string;
}

export class PostedCommentRepository {
  private readonly db: Database;

  public constructor(db: Database) {
    this.db = db;
  }

  public getById(id: string): PostedComment | null {
    const row = this.db.query<PostedCommentRow, [string]>("SELECT * FROM posted_comments WHERE id = ?").get(id);

    return row === null ? null : this.toRecord(row);
  }

  public getByRequestId(requestId: string): PostedComment | null {
    const row = this.db
      .query<PostedCommentRow, [string]>("SELECT * FROM posted_comments WHERE request_id = ?")
      .get(requestId);

    return row === null ? null : this.toRecord(row);
  }

  public getActiveForFingerprint(projectId: string, mrNumber: number, fingerprint: string): PostedComment | null {
    const row = this.db
      .query<PostedCommentRow, [string, number, string]>(
        `SELECT * FROM posted_comments
         WHERE project_id = ? AND mr_number = ? AND fingerprint = ?
           AND source IN ('finding', 'edited')
           AND state IN ('sending', 'posted', 'unknown')
         LIMIT 1`,
      )
      .get(projectId, mrNumber, fingerprint);

    return row === null ? null : this.toRecord(row);
  }

  public listForMr(projectId: string, mrNumber: number): PostedComment[] {
    const rows = this.db
      .query<PostedCommentRow, [string, number]>(
        "SELECT * FROM posted_comments WHERE project_id = ? AND mr_number = ? ORDER BY created_at DESC",
      )
      .all(projectId, mrNumber);

    return rows.map((row) => this.toRecord(row));
  }

  public createSending(input: CreatePostedCommentInput): PostedComment {
    const id = Bun.randomUUIDv7();
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO posted_comments (
          id, request_id, project_id, mr_number, run_id, finding_id, fingerprint,
          kind, source, body, file, start_line, end_line, head_sha, state, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sending', ?)`,
      )
      .run(
        id,
        input.requestId,
        input.projectId,
        input.mrNumber,
        input.runId,
        input.findingId,
        input.fingerprint,
        input.kind,
        input.source,
        input.body,
        input.file,
        input.startLine,
        input.endLine,
        input.headSha,
        now,
      );

    return this.getById(id)!;
  }

  public markPosted(
    id: string,
    input: { readonly ref: string | null; readonly url: string | null; readonly kind?: "line" | "general" },
  ): PostedComment {
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE posted_comments SET
          state = 'posted',
          kind = COALESCE(?, kind),
          platform_ref = ?,
          url = ?,
          error = NULL,
          posted_at = ?
        WHERE id = ?`,
      )
      .run(input.kind ?? null, input.ref, input.url, now, id);

    return this.getById(id)!;
  }

  public markFailed(id: string, error: string): PostedComment {
    this.db.prepare("UPDATE posted_comments SET state = 'failed', error = ? WHERE id = ?").run(error, id);

    return this.getById(id)!;
  }

  public markUnknown(id: string, error: string): PostedComment {
    this.db.prepare("UPDATE posted_comments SET state = 'unknown', error = ? WHERE id = ?").run(error, id);

    return this.getById(id)!;
  }

  private toRecord(row: PostedCommentRow): PostedComment {
    return {
      id: row.id,
      requestId: row.request_id,
      projectId: row.project_id,
      mrNumber: row.mr_number,
      runId: row.run_id,
      findingId: row.finding_id,
      fingerprint: row.fingerprint,
      kind: row.kind,
      source: row.source,
      body: row.body,
      file: row.file,
      startLine: row.start_line,
      endLine: row.end_line,
      headSha: row.head_sha,
      state: row.state,
      ref: row.platform_ref,
      url: row.url,
      error: row.error,
      createdAt: row.created_at,
      postedAt: row.posted_at,
    };
  }
}
