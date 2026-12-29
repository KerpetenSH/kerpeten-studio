import { GitLabDiffLines } from "../platform/GitLabDiffLines.ts";
import type { PlatformDiffFile, PlatformPostOutcome } from "../platform/PlatformClient.ts";
import type { MergeRequestService } from "../platform/MergeRequestService.ts";
import type {
  FindingCommentRequest,
  FindingDraft,
  GeneralCommentRequest,
  LineCommentRequest,
  PostedComment,
  ProjectDetail,
} from "../shared/types/api.ts";
import type { PostedCommentRepository } from "../storage/PostedCommentRepository.ts";
import type { ReviewRunRepository } from "../storage/ReviewRunRepository.ts";
import { CommentMarker } from "./CommentMarker.ts";
import { CommentRenderer } from "./CommentRenderer.ts";

export class CommentPostError extends Error {
  public readonly statusCode: number;

  public readonly code: string;

  public readonly details?: unknown;

  public constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class CommentPoster {
  private readonly mrService: MergeRequestService;

  private readonly runRepo: ReviewRunRepository;

  private readonly commentRepo: PostedCommentRepository;

  private readonly onCommentUpdated: (comment: PostedComment) => void;

  public constructor(
    mrService: MergeRequestService,
    runRepo: ReviewRunRepository,
    commentRepo: PostedCommentRepository,
    onCommentUpdated: (comment: PostedComment) => void,
  ) {
    this.mrService = mrService;
    this.runRepo = runRepo;
    this.commentRepo = commentRepo;
    this.onCommentUpdated = onCommentUpdated;
  }

  public buildFindingDraft(findingId: string): FindingDraft {
    const found = this.runRepo.getFinding(findingId);

    if (found === null) {
      throw new CommentPostError(404, "not_found", "Finding not found");
    }

    const { finding, run } = found;
    const parsedFinding = this.parseJsonObject(finding.finding_json);
    const fullBody = CommentRenderer.renderFinding({
      title: finding.title,
      category: finding.category,
      priority: finding.priority,
      score: finding.score,
      verdict: finding.verdict,
      extraReview: finding.extra_review,
      finding: parsedFinding,
      plannedBody: finding.planned_body,
      marker: finding.marker,
    });

    const hints: string[] = [];

    if (finding.cites_studio_rules === 1) {
      hints.push("This finding cites your Studio default REVIEW.md rules; teammates cannot open that file directly.");
    }

    if (finding.commentable === 0) {
      hints.push("Lines are outside the MR diff hunk; post as a general comment instead.");
    }

    if (run.failure_reason === "attribution_mismatch") {
      hints.push("Posting is disabled because this run failed attribution verification.");
    }

    return {
      findingId: finding.id,
      body: CommentMarker.stripAll(fullBody),
      marker: finding.marker,
      commentable: finding.commentable === 1,
      hints,
    };
  }

  public async postFindingComment(
    project: ProjectDetail,
    findingId: string,
    request: FindingCommentRequest,
  ): Promise<PostedComment> {
    if (!request.requestId || request.requestId.trim() === "") {
      throw new CommentPostError(400, "invalid_request", "requestId is required");
    }

    const existingByReq = this.commentRepo.getByRequestId(request.requestId);

    if (existingByReq !== null) return existingByReq;

    const found = this.runRepo.getFinding(findingId);

    if (found === null || found.run.project_id !== project.id) {
      throw new CommentPostError(404, "not_found", "Finding not found");
    }

    const { finding, run } = found;

    if (run.failure_reason === "attribution_mismatch") {
      throw new CommentPostError(409, "attribution_mismatch", "Posting is disabled for runs with attribution mismatch");
    }

    const source = request.mode === "as_is" ? "finding" : request.mode === "edited" ? "edited" : "custom";

    if (source === "finding" || source === "edited") {
      const duplicate = this.commentRepo.getActiveForFingerprint(project.id, run.mr_number, finding.fingerprint);

      if (duplicate !== null) {
        if (duplicate.state === "unknown") {
          throw new CommentPostError(
            409,
            "delivery_unknown",
            "Previous post delivery status is unknown; reconcile before retrying",
            { commentId: duplicate.id },
          );
        }

        throw new CommentPostError(409, "already_posted", "This finding has already been posted to this MR", {
          comment: duplicate,
        });
      }
    }

    const parsedFinding = this.parseJsonObject(finding.finding_json);
    const defaultBody = CommentRenderer.renderFinding({
      title: finding.title,
      category: finding.category,
      priority: finding.priority,
      score: finding.score,
      verdict: finding.verdict,
      extraReview: finding.extra_review,
      finding: parsedFinding,
      plannedBody: finding.planned_body,
      marker: finding.marker,
    });

    let finalBody: string;

    if (request.mode === "as_is") {
      finalBody = defaultBody;
    } else {
      const userText = (request.body ?? "").trim();

      if (userText === "") {
        throw new CommentPostError(400, "empty_body", "Comment body must not be empty");
      }

      const keepMarker = request.mode === "edited" ? true : request.keepMarker !== false;

      finalBody = keepMarker ? CommentMarker.withMarker(userText, finding.marker) : CommentMarker.stripAll(userText);
    }

    if (finalBody.length > CommentRenderer.MAX_COMMENT_CHARS) {
      throw new CommentPostError(
        400,
        "body_too_long",
        `Comment exceeds ${CommentRenderer.MAX_COMMENT_CHARS} characters`,
      );
    }

    const target = this.mrService.targetFor(project);
    const client = this.mrService.clientFor(target.platform);
    const freshMr = await this.mrService.fetchFreshDetail(project, run.mr_number);

    if (freshMr.state !== "open") {
      throw new CommentPostError(409, "mr_not_open", `MR #${run.mr_number} is ${freshMr.state}; cannot post new comments`);
    }

    if (freshMr.headSha !== run.head_sha) {
      if (target.platform === "gitlab" || request.allowOutdatedHead !== true) {
        throw new CommentPostError(
          409,
          "head_moved",
          `MR #${run.mr_number} head moved from ${run.head_sha.slice(0, 12)} to ${freshMr.headSha.slice(0, 12)}`,
          { reviewedHead: run.head_sha, currentHead: freshMr.headSha, canForce: target.platform === "github" },
        );
      }
    }

    const startLine = request.startLine ?? finding.start_line;
    const endLine = request.endLine ?? finding.end_line;
    const postAsGeneral =
      request.asGeneral === true ||
      (request.mode === "as_is" && (finding.action === "summary" || finding.action === "stored"));

    if (!postAsGeneral) {
      const diffFiles = await client.getDiffFiles(target, run.mr_number);

      this.requireCommentableRange(diffFiles, finding.file, startLine, endLine);
    }

    const record = this.commentRepo.createSending({
      requestId: request.requestId,
      projectId: project.id,
      mrNumber: run.mr_number,
      runId: run.id,
      findingId: finding.id,
      fingerprint: finding.fingerprint,
      kind: postAsGeneral ? "general" : "line",
      source,
      body: finalBody,
      file: postAsGeneral ? null : finding.file,
      startLine: postAsGeneral ? null : startLine,
      endLine: postAsGeneral ? null : endLine,
      headSha: run.head_sha,
    });

    this.onCommentUpdated(record);

    const outcome = postAsGeneral
      ? await client.postGeneralComment(target, run.mr_number, finalBody)
      : await client.postLineComment(target, run.mr_number, {
          headSha: run.head_sha,
          file: finding.file,
          startLine,
          endLine,
          body: finalBody,
        });

    this.mrService.invalidateDiscussions(project.id, run.mr_number);

    return this.finish(record, outcome);
  }

  public async postGeneralComment(
    project: ProjectDetail,
    mrNumber: number,
    request: GeneralCommentRequest,
  ): Promise<PostedComment> {
    if (!request.requestId || request.requestId.trim() === "") {
      throw new CommentPostError(400, "invalid_request", "requestId is required");
    }

    const existing = this.commentRepo.getByRequestId(request.requestId);

    if (existing !== null) return existing;

    const body = request.body.trim();

    if (body === "") {
      throw new CommentPostError(400, "empty_body", "Comment body must not be empty");
    }

    if (body.length > CommentRenderer.MAX_COMMENT_CHARS) {
      throw new CommentPostError(400, "body_too_long", `Comment exceeds ${CommentRenderer.MAX_COMMENT_CHARS} characters`);
    }

    const target = this.mrService.targetFor(project);
    const client = this.mrService.clientFor(target.platform);
    const freshMr = await this.mrService.fetchFreshDetail(project, mrNumber);

    if (freshMr.state !== "open") {
      throw new CommentPostError(409, "mr_not_open", `MR #${mrNumber} is ${freshMr.state}; cannot post new comments`);
    }

    const record = this.commentRepo.createSending({
      requestId: request.requestId,
      projectId: project.id,
      mrNumber,
      runId: request.runId ?? null,
      findingId: null,
      fingerprint: null,
      kind: "general",
      source: "general",
      body,
      file: null,
      startLine: null,
      endLine: null,
      headSha: freshMr.headSha,
    });

    this.onCommentUpdated(record);

    const outcome = await client.postGeneralComment(target, mrNumber, body);

    this.mrService.invalidateDiscussions(project.id, mrNumber);

    return this.finish(record, outcome);
  }

  public async postLineComment(
    project: ProjectDetail,
    mrNumber: number,
    request: LineCommentRequest,
  ): Promise<PostedComment> {
    this.requireLineRequest(request);

    const body = request.body.trim();

    if (body === "") {
      throw new CommentPostError(400, "empty_body", "Comment body must not be empty");
    }

    if (body.length > CommentRenderer.MAX_COMMENT_CHARS) {
      throw new CommentPostError(400, "body_too_long", `Comment exceeds ${CommentRenderer.MAX_COMMENT_CHARS} characters`);
    }

    const existing = this.commentRepo.getByRequestId(request.requestId);

    if (existing !== null) return existing;

    const target = this.mrService.targetFor(project);
    const client = this.mrService.clientFor(target.platform);
    const freshMr = await this.mrService.fetchFreshDetail(project, mrNumber);

    if (freshMr.state !== "open") {
      throw new CommentPostError(409, "mr_not_open", `MR #${mrNumber} is ${freshMr.state}; cannot post new comments`);
    }

    if (freshMr.headSha !== request.headSha) {
      throw new CommentPostError(
        409,
        "head_moved",
        `MR #${mrNumber} head moved from ${request.headSha.slice(0, 12)} to ${freshMr.headSha.slice(0, 12)}`,
        { viewedHead: request.headSha, currentHead: freshMr.headSha },
      );
    }

    const diffFiles = await client.getDiffFiles(target, mrNumber);

    this.requireCommentableRange(diffFiles, request.file, request.startLine, request.endLine);

    const record = this.commentRepo.createSending({
      requestId: request.requestId,
      projectId: project.id,
      mrNumber,
      runId: null,
      findingId: null,
      fingerprint: null,
      kind: "line",
      source: "custom",
      body,
      file: request.file,
      startLine: request.startLine,
      endLine: request.endLine,
      headSha: request.headSha,
    });

    this.onCommentUpdated(record);

    const outcome = await client.postLineComment(target, mrNumber, {
      headSha: request.headSha,
      file: request.file,
      startLine: request.startLine,
      endLine: request.endLine,
      body,
    });

    this.mrService.invalidateDiscussions(project.id, mrNumber);

    return this.finish(record, outcome);
  }

  public async reconcile(project: ProjectDetail, commentId: string): Promise<PostedComment> {
    const existing = this.commentRepo.getById(commentId);

    if (existing === null || existing.projectId !== project.id) {
      throw new CommentPostError(404, "not_found", "Comment record not found");
    }

    if (existing.state === "posted") return existing;

    const discussions = await this.mrService.getDiscussions(project, existing.mrNumber, true);
    const targetMarker = CommentMarker.extractFromBody(existing.body);

    const needsAnchor = existing.kind === "line" && targetMarker === null;

    for (const thread of discussions) {
      for (const note of thread.notes) {
        if (needsAnchor && (note.file !== existing.file || note.endLine !== existing.endLine)) continue;

        const bodyMatches = note.body.trimEnd() === existing.body.trimEnd();
        const markerMatches = targetMarker !== null && note.body.trimEnd().endsWith(targetMarker);

        if (bodyMatches || markerMatches) {
          const updated = this.commentRepo.markPosted(existing.id, {
            ref: note.ref,
            url: note.url,
            kind: note.kind,
          });

          this.onCommentUpdated(updated);

          return updated;
        }
      }
    }

    const updated = this.commentRepo.markFailed(existing.id, "Not found on platform during reconcile; safe to retry");

    this.onCommentUpdated(updated);

    return updated;
  }

  private requireLineRequest(request: LineCommentRequest): void {
    const invalid = (message: string): CommentPostError => new CommentPostError(400, "invalid_request", message);

    if (typeof request !== "object" || request === null) throw invalid("A line comment object is required");

    if (typeof request.requestId !== "string" || request.requestId.trim() === "") throw invalid("requestId is required");

    if (typeof request.file !== "string" || request.file === "") throw invalid("file is required");

    if (typeof request.headSha !== "string" || !/^[0-9a-f]{40}$/i.test(request.headSha)) {
      throw invalid("headSha must be 40 hexadecimal characters");
    }

    if (
      !Number.isInteger(request.startLine) ||
      !Number.isInteger(request.endLine) ||
      request.startLine < 1 ||
      request.endLine < request.startLine
    ) {
      throw invalid("startLine and endLine must be integers with 1 <= startLine <= endLine");
    }

    if (typeof request.body !== "string") throw invalid("body is required");
  }

  private requireCommentableRange(
    files: ReadonlyMap<string, PlatformDiffFile>,
    file: string,
    startLine: number,
    endLine: number,
  ): void {
    const fileDiff = files.get(file);

    if (fileDiff === undefined || fileDiff.collapsed || fileDiff.tooLarge) {
      throw new CommentPostError(
        422,
        "not_commentable",
        `File ${file} is not commentable in the current MR diff; post as a general comment instead`,
      );
    }

    if (!new GitLabDiffLines(fileDiff.diff).hasRange(startLine, endLine)) {
      throw new CommentPostError(
        422,
        "not_commentable",
        `Lines ${startLine}-${endLine} of ${file} are outside the diff hunks; post as a general comment instead`,
      );
    }
  }

  private finish(record: PostedComment, outcome: PlatformPostOutcome): PostedComment {
    const updated =
      outcome.state === "posted"
        ? this.commentRepo.markPosted(record.id, { ref: outcome.ref, url: outcome.url, kind: outcome.kind })
        : outcome.state === "unknown"
          ? this.commentRepo.markUnknown(record.id, outcome.error ?? "Delivery status unknown")
          : this.commentRepo.markFailed(record.id, outcome.error ?? "Failed to post comment");

    this.onCommentUpdated(updated);

    if (updated.state === "failed") {
      throw new CommentPostError(502, "platform_post_failed", updated.error ?? "Failed to post comment", {
        comment: updated,
      });
    }

    return updated;
  }

  private parseJsonObject(raw: string): Record<string, unknown> {
    try {
      const parsed = JSON.parse(raw) as unknown;

      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
}
