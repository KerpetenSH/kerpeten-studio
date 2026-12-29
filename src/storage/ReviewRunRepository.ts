import type { Database } from "bun:sqlite";
import type {
  LogLine,
  PostedComment,
  ReviewRunDetail,
  ReviewRunSummary,
  RunAttribution,
  RunFindingRecord,
  RunState,
  Snippet,
  UsageEntry,
} from "../shared/types/api.ts";

interface ReviewRunRow {
  readonly id: string;
  readonly project_id: string;
  readonly project_name?: string;
  readonly mr_number: number;
  readonly mr_title: string;
  readonly head_sha: string;
  readonly base_sha: string;
  readonly state: RunState;
  readonly phase: string | null;
  readonly full_review: number;
  readonly extra_context: string | null;
  readonly kerpeten_version: string;
  readonly reviewer_provider: string | null;
  readonly reviewer_model: string | null;
  readonly reviewer_effort: string | null;
  readonly reviewer_profile: string | null;
  readonly judge_provider: string | null;
  readonly judge_model: string | null;
  readonly judge_effort: string | null;
  readonly guide_provider: string | null;
  readonly guide_model: string | null;
  readonly guide_effort: string | null;
  readonly attribution_json: string | null;
  readonly effective_config_json: string | null;
  readonly effective_review_md: string | null;
  readonly config_hash: string | null;
  readonly process_group: number | null;
  readonly exit_code: number | null;
  readonly failure_reason: string | null;
  readonly failure_message: string | null;
  readonly review_json: string | null;
  readonly finding_count: number | null;
  readonly input_tokens: number | null;
  readonly output_tokens: number | null;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly finished_at: string | null;
  readonly highest_score?: number | null;
}

interface FindingRow {
  readonly id: string;
  readonly run_id: string;
  readonly position: number;
  readonly fingerprint: string;
  readonly file: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly category: string;
  readonly title: string;
  readonly priority: string | null;
  readonly score: number | null;
  readonly verdict: string | null;
  readonly action: string;
  readonly extra_review: string | null;
  readonly finding_json: string;
  readonly planned_body: string | null;
  readonly marker: string;
  readonly commentable: number;
  readonly cites_studio_rules: number;
  readonly snippet_json: string | null;
}

interface LogRow {
  readonly seq: number;
  readonly at: string;
  readonly kind: "studio" | "log" | "notice";
  readonly level: string | null;
  readonly text: string;
}

export interface CreateRunInput {
  readonly projectId: string;
  readonly mrNumber: number;
  readonly mrTitle: string;
  readonly headSha: string;
  readonly baseSha: string;
  readonly fullReview: boolean;
  readonly extraContext: string | null;
  readonly kerpetenVersion: string;
}

export interface StoreFindingInput {
  readonly position: number;
  readonly fingerprint: string;
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly category: string;
  readonly title: string;
  readonly priority: string | null;
  readonly score: number | null;
  readonly verdict: string | null;
  readonly action: string;
  readonly extraReview: string | null;
  readonly finding: Record<string, unknown>;
  readonly plannedBody: string | null;
  readonly marker: string;
  readonly commentable: boolean;
  readonly citesStudioRules: boolean;
  readonly snippet: Snippet | null;
}

export class ReviewRunRepository {
  private readonly db: Database;

  public constructor(db: Database) {
    this.db = db;
  }

  public create(input: CreateRunInput): ReviewRunSummary {
    const id = Bun.randomUUIDv7();
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO review_runs (
          id, project_id, mr_number, mr_title, head_sha, base_sha, state, phase,
          full_review, extra_context, kerpeten_version, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'queued', 'queued', ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.mrNumber,
        input.mrTitle,
        input.headSha,
        input.baseSha,
        input.fullReview ? 1 : 0,
        input.extraContext,
        input.kerpetenVersion,
        now,
      );

    return this.getSummary(id)!;
  }

  public hasActiveRun(projectId: string, mrNumber: number): boolean {
    const row = this.db
      .query<{ c: number }, [string, number]>(
        "SELECT COUNT(*) AS c FROM review_runs WHERE project_id = ? AND mr_number = ? AND state IN ('queued', 'preparing', 'running')",
      )
      .get(projectId, mrNumber);

    return (row?.c ?? 0) > 0;
  }

  public listActive(): readonly { readonly id: string; readonly state: RunState; readonly processGroup: number | null }[] {
    const rows = this.db
      .query<{ id: string; state: RunState; process_group: number | null }, []>(
        "SELECT id, state, process_group FROM review_runs WHERE state IN ('queued', 'preparing', 'running')",
      )
      .all();

    return rows.map((row) => ({ id: row.id, state: row.state, processGroup: row.process_group }));
  }

  public markPreparing(id: string, phase: string): void {
    const now = new Date().toISOString();

    this.db
      .prepare("UPDATE review_runs SET state = 'preparing', phase = ?, started_at = COALESCE(started_at, ?) WHERE id = ?")
      .run(phase, now, id);
  }

  public updatePhase(id: string, phase: string): void {
    this.db.prepare("UPDATE review_runs SET phase = ? WHERE id = ?").run(phase, id);
  }

  public markRunning(
    id: string,
    input: {
      readonly headSha: string;
      readonly baseSha: string;
      readonly mrTitle: string;
      readonly attribution: RunAttribution;
      readonly effectiveConfig: Record<string, unknown>;
      readonly effectiveReviewMd: string | null;
      readonly processGroup: number | null;
    },
  ): void {
    const now = new Date().toISOString();
    const { reviewer, judge, guide } = input.attribution;

    this.db
      .prepare(
        `UPDATE review_runs SET
          mr_title = ?,
          head_sha = ?,
          base_sha = ?,
          state = 'running',
          phase = 'running',
          reviewer_provider = ?,
          reviewer_model = ?,
          reviewer_effort = ?,
          reviewer_profile = ?,
          judge_provider = ?,
          judge_model = ?,
          judge_effort = ?,
          guide_provider = ?,
          guide_model = ?,
          guide_effort = ?,
          attribution_json = ?,
          effective_config_json = ?,
          effective_review_md = ?,
          process_group = ?,
          started_at = COALESCE(started_at, ?)
        WHERE id = ?`,
      )
      .run(
        input.mrTitle,
        input.headSha,
        input.baseSha,
        reviewer.provider,
        reviewer.model,
        reviewer.effort,
        reviewer.profile,
        judge.provider,
        judge.model,
        judge.effort,
        guide?.provider ?? null,
        guide?.model ?? null,
        guide?.effort ?? null,
        JSON.stringify(input.attribution),
        JSON.stringify(input.effectiveConfig),
        input.effectiveReviewMd,
        input.processGroup,
        now,
        id,
      );
  }

  public setProcessGroup(id: string, processGroup: number | null): void {
    this.db.prepare("UPDATE review_runs SET process_group = ? WHERE id = ?").run(processGroup, id);
  }

  public complete(
    id: string,
    input: {
      readonly state: "succeeded" | "partial" | "failed";
      readonly exitCode: number | null;
      readonly configHash: string | null;
      readonly attribution?: RunAttribution;
      readonly failureReason: string | null;
      readonly failureMessage: string | null;
      readonly reviewJson: Record<string, unknown> | null;
      readonly findings: readonly StoreFindingInput[];
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
    },
  ): void {
    const now = new Date().toISOString();

    this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE review_runs SET
            state = ?,
            phase = ?,
            exit_code = ?,
            config_hash = COALESCE(?, config_hash),
            attribution_json = COALESCE(?, attribution_json),
            failure_reason = ?,
            failure_message = ?,
            review_json = ?,
            finding_count = ?,
            input_tokens = ?,
            output_tokens = ?,
            process_group = NULL,
            finished_at = ?
          WHERE id = ?`,
        )
        .run(
          input.state,
          input.state === "failed" ? "failed" : "complete",
          input.exitCode,
          input.configHash,
          input.attribution ? JSON.stringify(input.attribution) : null,
          input.failureReason,
          input.failureMessage,
          input.reviewJson ? JSON.stringify(input.reviewJson) : null,
          input.findings.length,
          input.inputTokens,
          input.outputTokens,
          now,
          id,
        );

      this.db.prepare("DELETE FROM run_findings WHERE run_id = ?").run(id);

      const insertFinding = this.db.prepare(
        `INSERT INTO run_findings (
          id, run_id, position, fingerprint, file, start_line, end_line, category,
          title, priority, score, verdict, action, extra_review, finding_json,
          planned_body, marker, commentable, cites_studio_rules, snippet_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const finding of input.findings) {
        insertFinding.run(
          Bun.randomUUIDv7(),
          id,
          finding.position,
          finding.fingerprint,
          finding.file,
          finding.startLine,
          finding.endLine,
          finding.category,
          finding.title,
          finding.priority,
          finding.score,
          finding.verdict,
          finding.action,
          finding.extraReview,
          JSON.stringify(finding.finding),
          finding.plannedBody,
          finding.marker,
          finding.commentable ? 1 : 0,
          finding.citesStudioRules ? 1 : 0,
          finding.snippet ? JSON.stringify(finding.snippet) : null,
        );
      }
    })();

    this.enforceRetention(id);
  }

  public markFailed(id: string, reason: string, message: string, exitCode: number | null = null): void {
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE review_runs SET
          state = 'failed',
          phase = 'failed',
          exit_code = COALESCE(?, exit_code),
          failure_reason = ?,
          failure_message = ?,
          process_group = NULL,
          finished_at = ?
        WHERE id = ?`,
      )
      .run(exitCode, reason, message, now, id);
  }

  public markCancelled(id: string): void {
    const now = new Date().toISOString();

    this.db
      .prepare(
        "UPDATE review_runs SET state = 'cancelled', phase = 'cancelled', process_group = NULL, finished_at = ? WHERE id = ?",
      )
      .run(now, id);
  }

  public markInterrupted(id: string): void {
    const now = new Date().toISOString();

    this.db
      .prepare(
        "UPDATE review_runs SET state = 'interrupted', phase = 'interrupted', process_group = NULL, finished_at = ? WHERE id = ?",
      )
      .run(now, id);
  }

  public appendLogs(runId: string, lines: readonly Omit<LogLine, "seq">[]): LogLine[] {
    if (lines.length === 0) return [];

    const maxRow = this.db.query<{ max_seq: number | null }, [string]>("SELECT MAX(seq) AS max_seq FROM run_logs WHERE run_id = ?").get(runId);
    let seq = maxRow?.max_seq ?? 0;
    const stmt = this.db.prepare("INSERT INTO run_logs (run_id, seq, at, kind, level, text) VALUES (?, ?, ?, ?, ?, ?)");
    const inserted: LogLine[] = [];

    this.db.transaction(() => {
      for (const line of lines) {
        seq += 1;
        stmt.run(runId, seq, line.at, line.kind, line.level, line.text);
        inserted.push({ seq, ...line });
      }
    })();

    return inserted;
  }

  public getLogs(runId: string, afterSeq = 0): LogLine[] {
    const rows = this.db
      .query<LogRow, [string, number]>("SELECT seq, at, kind, level, text FROM run_logs WHERE run_id = ? AND seq > ? ORDER BY seq ASC")
      .all(runId, afterSeq);

    return rows;
  }

  public getSummary(id: string): ReviewRunSummary | null {
    const row = this.db
      .query<ReviewRunRow, [string]>(
        `SELECT r.*, p.name AS project_name,
          (SELECT MAX(f.score) FROM run_findings f WHERE f.run_id = r.id) AS highest_score
         FROM review_runs r
         JOIN projects p ON p.id = r.project_id
         WHERE r.id = ?`,
      )
      .get(id);

    return row === null ? null : this.toSummary(row);
  }

  public getLatestForMr(projectId: string, mrNumber: number): ReviewRunSummary | null {
    const row = this.db
      .query<ReviewRunRow, [string, number]>(
        `SELECT r.*, p.name AS project_name,
          (SELECT MAX(f.score) FROM run_findings f WHERE f.run_id = r.id) AS highest_score
         FROM review_runs r
         JOIN projects p ON p.id = r.project_id
         WHERE r.project_id = ? AND r.mr_number = ?
         ORDER BY r.created_at DESC LIMIT 1`,
      )
      .get(projectId, mrNumber);

    return row === null ? null : this.toSummary(row);
  }

  public getLatestByProject(projectId: string): Map<number, ReviewRunSummary> {
    const rows = this.db
      .query<ReviewRunRow, [string]>(
        `WITH ranked AS (
          SELECT r.*,
            ROW_NUMBER() OVER (PARTITION BY r.mr_number ORDER BY r.created_at DESC) AS rn
          FROM review_runs r
          WHERE r.project_id = ?
        )
        SELECT ranked.*, p.name AS project_name,
          (SELECT MAX(f.score) FROM run_findings f WHERE f.run_id = ranked.id) AS highest_score
        FROM ranked
        JOIN projects p ON p.id = ranked.project_id
        WHERE ranked.rn = 1`,
      )
      .all(projectId);

    const map = new Map<number, ReviewRunSummary>();

    for (const row of rows) {
      map.set(row.mr_number, this.toSummary(row));
    }

    return map;
  }

  public getLatestAll(): Map<string, ReviewRunSummary> {
    const rows = this.db
      .query<ReviewRunRow, []>(
        `WITH ranked AS (
          SELECT r.*,
            ROW_NUMBER() OVER (PARTITION BY r.project_id, r.mr_number ORDER BY r.created_at DESC) AS rn
          FROM review_runs r
        )
        SELECT ranked.*, p.name AS project_name,
          (SELECT MAX(f.score) FROM run_findings f WHERE f.run_id = ranked.id) AS highest_score
        FROM ranked
        JOIN projects p ON p.id = ranked.project_id
        WHERE ranked.rn = 1`,
      )
      .all();

    const map = new Map<string, ReviewRunSummary>();

    for (const row of rows) {
      map.set(`${row.project_id}:${row.mr_number}`, this.toSummary(row));
    }

    return map;
  }

  public listRuns(filters: {
    readonly projectId?: string;
    readonly mrNumber?: number;
    readonly state?: RunState;
    readonly limit?: number;
  }): ReviewRunSummary[] {
    const where: string[] = [];
    const params: (string | number)[] = [];

    if (filters.projectId !== undefined) {
      where.push("r.project_id = ?");
      params.push(filters.projectId);
    }

    if (filters.mrNumber !== undefined) {
      where.push("r.mr_number = ?");
      params.push(filters.mrNumber);
    }

    if (filters.state !== undefined) {
      where.push("r.state = ?");
      params.push(filters.state);
    }

    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

    const rows = this.db
      .query<ReviewRunRow, (string | number)[]>(
        `SELECT r.*, p.name AS project_name,
          (SELECT MAX(f.score) FROM run_findings f WHERE f.run_id = r.id) AS highest_score
         FROM review_runs r
         JOIN projects p ON p.id = r.project_id
         ${clause}
         ORDER BY r.created_at DESC
         LIMIT ?`,
      )
      .all(...params, limit);

    return rows.map((row) => this.toSummary(row));
  }

  public getDetail(
    id: string,
    postedLookup: (projectId: string, mrNumber: number) => PostedComment[],
    stripMarker: (body: string) => string,
  ): ReviewRunDetail | null {
    const row = this.db
      .query<ReviewRunRow, [string]>(
        `SELECT r.*, p.name AS project_name,
          (SELECT MAX(f.score) FROM run_findings f WHERE f.run_id = r.id) AS highest_score
         FROM review_runs r
         JOIN projects p ON p.id = r.project_id
         WHERE r.id = ?`,
      )
      .get(id);

    if (row === null) return null;

    const postedComments = postedLookup(row.project_id, row.mr_number);
    const postedByFingerprint = new Map<string, PostedComment>();

    for (const comment of postedComments) {
      if (comment.fingerprint !== null && comment.state !== "failed") {
        postedByFingerprint.set(comment.fingerprint, comment);
      }
    }

    const findingRows = this.db
      .query<FindingRow, [string]>("SELECT * FROM run_findings WHERE run_id = ? ORDER BY position ASC")
      .all(id);

    const findings: RunFindingRecord[] = findingRows.map((findingRow) => {
      const finding = this.parseJsonObject(findingRow.finding_json) ?? {};
      const snippet = this.parseJsonValue<Snippet>(findingRow.snippet_json);

      return {
        id: findingRow.id,
        runId: findingRow.run_id,
        position: findingRow.position,
        fingerprint: findingRow.fingerprint,
        file: findingRow.file,
        startLine: findingRow.start_line,
        endLine: findingRow.end_line,
        category: findingRow.category,
        title: findingRow.title,
        priority: findingRow.priority,
        score: findingRow.score,
        verdict: findingRow.verdict,
        action: findingRow.action,
        extraReview: findingRow.extra_review,
        finding,
        plannedBody: findingRow.planned_body,
        marker: findingRow.marker,
        commentable: findingRow.commentable === 1,
        citesStudioRules: findingRow.cites_studio_rules === 1,
        snippet,
        posted: postedByFingerprint.get(findingRow.fingerprint) ?? null,
      };
    });

    const reviewJson = this.parseJsonObject(row.review_json);
    const commentPlan = reviewJson?.comment_plan as { summary?: { body?: unknown } } | undefined;
    const summaryBody = typeof commentPlan?.summary?.body === "string" ? commentPlan.summary.body : null;
    const usageRaw = reviewJson?.usage;
    const usage: UsageEntry[] = Array.isArray(usageRaw) ? (usageRaw as UsageEntry[]) : [];

    return {
      ...this.toSummary(row),
      extraContext: row.extra_context,
      attribution: this.parseJsonValue<RunAttribution>(row.attribution_json),
      effectiveConfig: this.parseJsonObject(row.effective_config_json),
      effectiveReviewMd: row.effective_review_md,
      configHash: row.config_hash,
      exitCode: row.exit_code,
      reviewJson,
      findings,
      postedComments,
      summaryBody,
      summaryBodyWithoutMarker: summaryBody === null ? null : stripMarker(summaryBody),
      usage,
    };
  }

  public getFinding(findingId: string): {
    readonly finding: FindingRow;
    readonly run: ReviewRunRow;
  } | null {
    const finding = this.db.query<FindingRow, [string]>("SELECT * FROM run_findings WHERE id = ?").get(findingId);

    if (finding === null) return null;

    const run = this.db.query<ReviewRunRow, [string]>("SELECT * FROM review_runs WHERE id = ?").get(finding.run_id);

    if (run === null) return null;

    return { finding, run };
  }

  public getRawJson(id: string): Record<string, unknown> | null {
    const row = this.db.query<{ review_json: string | null }, [string]>("SELECT review_json FROM review_runs WHERE id = ?").get(id);

    return row === null ? null : this.parseJsonObject(row.review_json);
  }

  public deleteFinished(id: string): boolean {
    const info = this.db
      .prepare("DELETE FROM review_runs WHERE id = ? AND state NOT IN ('queued', 'preparing', 'running')")
      .run(id);

    return info.changes > 0;
  }

  private enforceRetention(runId: string): void {
    const row = this.db.query<{ project_id: string }, [string]>("SELECT project_id FROM review_runs WHERE id = ?").get(runId);

    if (row === null) return;

    const oldRuns = this.db
      .query<{ id: string }, [string]>(
        `SELECT id FROM review_runs
         WHERE project_id = ? AND state NOT IN ('queued', 'preparing', 'running')
         ORDER BY created_at DESC LIMIT -1 OFFSET 50`,
      )
      .all(row.project_id);

    if (oldRuns.length === 0) return;

    this.db.transaction(() => {
      const clearJson = this.db.prepare("UPDATE review_runs SET review_json = NULL WHERE id = ?");
      const clearLogs = this.db.prepare("DELETE FROM run_logs WHERE run_id = ?");

      for (const old of oldRuns) {
        clearJson.run(old.id);
        clearLogs.run(old.id);
      }
    })();
  }

  private toSummary(row: ReviewRunRow): ReviewRunSummary {
    return {
      id: row.id,
      projectId: row.project_id,
      projectName: row.project_name,
      mrNumber: row.mr_number,
      mrTitle: row.mr_title,
      headSha: row.head_sha,
      baseSha: row.base_sha,
      state: row.state,
      phase: row.phase,
      fullReview: row.full_review === 1,
      kerpetenVersion: row.kerpeten_version,
      reviewerProvider: row.reviewer_provider,
      reviewerModel: row.reviewer_model,
      reviewerEffort: row.reviewer_effort,
      reviewerProfile: row.reviewer_profile,
      judgeProvider: row.judge_provider,
      judgeModel: row.judge_model,
      judgeEffort: row.judge_effort,
      guideProvider: row.guide_provider,
      guideModel: row.guide_model,
      guideEffort: row.guide_effort,
      findingCount: row.finding_count,
      highestScore: row.highest_score ?? null,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      failureReason: row.failure_reason,
      failureMessage: row.failure_message,
      createdAt: row.created_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    };
  }

  private parseJsonObject(raw: string | null): Record<string, unknown> | null {
    if (raw === null) return null;

    try {
      const parsed = JSON.parse(raw) as unknown;

      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  private parseJsonValue<T>(raw: string | null): T | null {
    if (raw === null) return null;

    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }
}
