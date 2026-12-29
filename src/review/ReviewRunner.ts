import type { EffectiveSetupResolver } from "../defaults/EffectiveSetupResolver.ts";
import { GitLabDiffLines } from "../platform/GitLabDiffLines.ts";
import type { MergeRequestService } from "../platform/MergeRequestService.ts";
import type { CommandRunner, SpawnedProcessHandle } from "../process/CommandRunner.ts";
import { Redactor } from "../process/Redactor.ts";
import type {
  LogLine,
  ProjectDetail,
  ReviewRunSummary,
  RunAttribution,
  RunState,
  StartRunRequest,
} from "../shared/types/api.ts";
import type { DefaultsRepository } from "../storage/DefaultsRepository.ts";
import type { ReviewRunRepository, StoreFindingInput } from "../storage/ReviewRunRepository.ts";
import type { SecretStore } from "../storage/SecretStore.ts";
import type { KerpetenCli } from "./KerpetenCli.ts";
import { LogParser, type ParsedStartedEvent } from "./LogParser.ts";
import type { RepositoryCache } from "./RepositoryCache.ts";
import { ReviewJsonReader } from "./ReviewJsonReader.ts";
import type { RunRepository } from "./RunRepository.ts";
import type { ShadowFile } from "./ShadowBase.ts";
import type { SnippetReader } from "./SnippetReader.ts";

interface QueuedJob {
  readonly runId: string;
  readonly project: ProjectDetail;
  readonly mrNumber: number;
  readonly request: StartRunRequest;
  readonly controller: AbortController;
  processHandle: SpawnedProcessHandle | null;
}

export interface ReviewRunnerCallbacks {
  readonly onRunState: (runId: string, state: RunState, phase: string | null) => void;
  readonly onRunLogs: (runId: string, lines: readonly LogLine[]) => void;
}

export class ReviewRunner {
  private static readonly MAX_CONCURRENT = 2;

  private readonly runner: CommandRunner;

  private readonly kerpeten: KerpetenCli;

  private readonly mrService: MergeRequestService;

  private readonly cache: RepositoryCache;

  private readonly runRepos: RunRepository;

  private readonly resolver: EffectiveSetupResolver;

  private readonly defaultsRepo: DefaultsRepository;

  private readonly runRepo: ReviewRunRepository;

  private readonly secrets: SecretStore;

  private readonly snippets: SnippetReader;

  private readonly callbacks: ReviewRunnerCallbacks;

  private readonly queue: QueuedJob[] = [];

  private readonly active = new Map<string, QueuedJob>();

  public constructor(deps: {
    readonly runner: CommandRunner;
    readonly kerpeten: KerpetenCli;
    readonly mrService: MergeRequestService;
    readonly cache: RepositoryCache;
    readonly runRepos: RunRepository;
    readonly resolver: EffectiveSetupResolver;
    readonly defaultsRepo: DefaultsRepository;
    readonly runRepo: ReviewRunRepository;
    readonly secrets: SecretStore;
    readonly snippets: SnippetReader;
    readonly callbacks: ReviewRunnerCallbacks;
  }) {
    this.runner = deps.runner;
    this.kerpeten = deps.kerpeten;
    this.mrService = deps.mrService;
    this.cache = deps.cache;
    this.runRepos = deps.runRepos;
    this.resolver = deps.resolver;
    this.defaultsRepo = deps.defaultsRepo;
    this.runRepo = deps.runRepo;
    this.secrets = deps.secrets;
    this.snippets = deps.snippets;
    this.callbacks = deps.callbacks;
  }

  public get activeCount(): number {
    return this.active.size;
  }

  public cancelQueuedOnly(): void {
    while (this.queue.length > 0) {
      const job = this.queue.shift()!;

      this.runRepo.markCancelled(job.runId);
      this.callbacks.onRunState(job.runId, "cancelled", "cancelled");
    }
  }

  public async waitForActive(): Promise<void> {
    while (this.active.size > 0) {
      await Bun.sleep(100);
    }
  }

  public async enqueue(
    project: ProjectDetail,
    mrNumber: number,
    mrTitle: string,
    headSha: string,
    baseSha: string,
    request: StartRunRequest,
  ): Promise<ReviewRunSummary> {
    if (this.runRepo.hasActiveRun(project.id, mrNumber)) {
      throw new Error(`A review run is already active for MR #${mrNumber}`);
    }

    const cli = await this.kerpeten.resolve();

    if (!cli.ok || cli.version === null) {
      throw new Error(cli.problem ?? "Kerpeten 0.17.0+ is not available");
    }

    const run = this.runRepo.create({
      projectId: project.id,
      mrNumber,
      mrTitle,
      headSha,
      baseSha,
      fullReview: request.full !== false,
      extraContext: request.extraContext ?? null,
      kerpetenVersion: cli.version,
    });

    const job: QueuedJob = {
      runId: run.id,
      project,
      mrNumber,
      request,
      controller: new AbortController(),
      processHandle: null,
    };

    this.queue.push(job);
    this.callbacks.onRunState(run.id, "queued", "queued");
    this.pump();

    return run;
  }

  public cancel(runId: string): boolean {
    const queuedIdx = this.queue.findIndex((item) => item.runId === runId);

    if (queuedIdx >= 0) {
      const [job] = this.queue.splice(queuedIdx, 1);

      if (job !== undefined) {
        this.runRepo.markCancelled(job.runId);
        this.callbacks.onRunState(job.runId, "cancelled", "cancelled");
      }

      return true;
    }

    const activeJob = this.active.get(runId);

    if (activeJob === undefined) return false;

    activeJob.controller.abort();
    activeJob.processHandle?.killGroup();

    return true;
  }

  private pump(): void {
    while (this.active.size < ReviewRunner.MAX_CONCURRENT && this.queue.length > 0) {
      const job = this.queue.shift()!;

      this.active.set(job.runId, job);
      void this.executeJob(job).finally(() => {
        this.active.delete(job.runId);
        this.pump();
      });
    }
  }

  private async executeJob(job: QueuedJob): Promise<void> {
    const { runId, project, mrNumber, request, controller } = job;
    const redactor = new Redactor(this.secrets.allSecretValues());
    const emitStudioLog = (text: string, level = "info"): void => {
      const inserted = this.runRepo.appendLogs(runId, [
        { at: new Date().toISOString(), kind: "studio", level, text: redactor.redact(text) },
      ]);

      this.callbacks.onRunLogs(runId, inserted);
    };

    let syntheticMergeBaseSha: string | null = null;

    try {
      this.runRepo.markPreparing(runId, "fetch");
      this.callbacks.onRunState(runId, "preparing", "fetch");
      emitStudioLog(`Preparing isolated review for ${project.name} MR #${mrNumber}`);

      const cli = await this.kerpeten.resolve();

      if (!cli.ok || cli.argvPrefix === null || cli.version === null) {
        throw new Error(cli.problem ?? "Kerpeten CLI >= 0.17.0 is unavailable");
      }

      const target = this.mrService.targetFor(project);
      const freshMr = await this.mrService.fetchFreshDetail(project, mrNumber);

      if (freshMr.state !== "open") {
        throw new Error(`MR #${mrNumber} is ${freshMr.state}; only open merge requests can be reviewed`);
      }

      if (freshMr.baseSha === null || freshMr.headSha === "") {
        throw new Error(`MR #${mrNumber} has no commit SHAs from ${target.platform}`);
      }

      if (controller.signal.aborted) {
        this.finishCancelled(runId);

        return;
      }

      const cached = await this.cache.fetchMergeRequest({
        project,
        platform: target.platform,
        mrNumber,
        headSha: freshMr.headSha,
        baseSha: freshMr.baseSha,
        targetBranch: freshMr.targetBranch,
        signal: controller.signal,
        onLog: (msg) => emitStudioLog(msg),
      });

      if (controller.signal.aborted) {
        this.finishCancelled(runId);

        return;
      }

      this.runRepo.updatePhase(runId, "config");
      this.callbacks.onRunState(runId, "preparing", "config");

      const defaults = this.defaultsRepo.getBundle();
      const plan = await this.resolver.resolveForCommit({
        project,
        repoPath: cached.cacheDir,
        baseRev: freshMr.baseSha,
        defaults,
        kerpetenVersion: cli.version,
        runOverrides: request.overrides,
      });

      if (!plan.ok || plan.attribution === null || plan.effectiveConfig === null) {
        throw new Error(plan.problems.join("; ") || "Effective configuration could not be resolved");
      }

      if (plan.untrustedEndpoints.length > 0) {
        const list = plan.untrustedEndpoints.map((e) => `${e.variable}=${e.url}`).join(", ");

        this.runRepo.markFailed(
          runId,
          "untrusted_endpoint",
          `Project defines untrusted endpoint(s): ${list}. Approve them in Project settings before running.`,
        );
        emitStudioLog(`Blocked: untrusted project endpoints (${list})`, "error");
        this.callbacks.onRunState(runId, "failed", "failed");

        return;
      }

      const shadowFiles: ShadowFile[] = [];
      const effectiveConfigJson = JSON.stringify(plan.effectiveConfig, null, 2);

      if (plan.configInjected) {
        shadowFiles.push({ path: ".kerpeten.yml", content: `${effectiveConfigJson}\n` });
      }

      if (plan.injectReviewMd !== null) {
        shadowFiles.push({ path: "REVIEW.md", content: plan.injectReviewMd });
      }

      for (const skill of plan.injectedSkills) {
        shadowFiles.push({ path: skill.repoPath, content: skill.content });
      }

      const expectedChangedFiles = await this.cache.changedFiles(
        cached.cacheDir,
        freshMr.baseSha,
        freshMr.headSha,
        controller.signal,
      );

      emitStudioLog(
        shadowFiles.length > 0
          ? `Injecting ${shadowFiles.length} Studio default file(s) into isolated shadow base`
          : "Using repository base configuration with no shadow overrides",
      );

      const preparedRepo = await this.runRepos.prepare({
        runId,
        cacheDir: cached.cacheDir,
        originUrl: cached.originUrl,
        baseSha: freshMr.baseSha,
        headSha: freshMr.headSha,
        expectedChangedFiles,
        shadowFiles,
        effectiveConfigJson: plan.configInjected ? effectiveConfigJson : null,
        platform: target.platform,
        host: target.host,
        extraContext: request.extraContext ?? null,
        signal: controller.signal,
      });

      syntheticMergeBaseSha = preparedRepo.shadow.syntheticMergeBaseSha;

      if (controller.signal.aborted) {
        this.finishCancelled(runId);

        return;
      }

      const args = [
        ...cli.argvPrefix,
        "review",
        "--dry-run",
        "--json",
        "--mr",
        String(mrNumber),
        ...(request.full === false ? [] : ["--full"]),
        ...(preparedRepo.extraContextPath === null ? [] : ["--extra-context", preparedRepo.extraContextPath]),
      ];

      const env: Record<string, string | undefined> = {
        ...this.secrets.resolvedEnv(),
        KERPETEN_LOG_LEVEL: "info",
        KERPETEN_STUDIO_RUN: runId,
        ...(plan.trustedEndpointsEnv === undefined ? {} : { KERPETEN_TRUSTED_ENDPOINTS: plan.trustedEndpointsEnv }),
      };

      const startedRef: { current: ParsedStartedEvent | null } = { current: null };
      let sawPartialNotice = false;
      const notices: string[] = [];
      let pendingBatch: Omit<LogLine, "seq">[] = [];
      let flushTimer: ReturnType<typeof setTimeout> | null = null;

      const flushLogs = (): void => {
        if (flushTimer !== null) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }

        if (pendingBatch.length === 0) return;

        const batch = pendingBatch;

        pendingBatch = [];
        const inserted = this.runRepo.appendLogs(runId, batch);

        this.callbacks.onRunLogs(runId, inserted);
      };

      const scheduleFlush = (): void => {
        if (flushTimer === null) {
          flushTimer = setTimeout(flushLogs, 100);
        }
      };

      const handle = this.runner.spawn(args, {
        cwd: preparedRepo.repoDir,
        env,
        detached: true,
        timeoutMs: 0,
        maxOutputBytes: 64 * 1024 * 1024,
        signal: controller.signal,
        onStderrLine: (rawLine) => {
          const clean = redactor.redact(
            ReviewJsonReader.replaceSyntheticSha(rawLine, syntheticMergeBaseSha, freshMr.baseSha!),
          );
          const parsed = LogParser.parseStderrLine(clean);

          if (parsed.started !== undefined) startedRef.current = parsed.started;

          if (parsed.partialNotice) sawPartialNotice = true;

          if (parsed.entry.kind === "notice" && parsed.entry.text.trim() !== "") {
            notices.push(parsed.entry.text.trim());
          }

          if (parsed.phase !== undefined) {
            this.runRepo.updatePhase(runId, parsed.phase);
            this.callbacks.onRunState(runId, "running", parsed.phase);
          }

          pendingBatch.push(parsed.entry);
          scheduleFlush();
        },
      });

      job.processHandle = handle;
      this.runRepo.markRunning(runId, {
        headSha: freshMr.headSha,
        baseSha: freshMr.baseSha,
        mrTitle: freshMr.title,
        attribution: plan.attribution,
        effectiveConfig: plan.effectiveConfig,
        effectiveReviewMd: plan.effectiveSetup.effectiveReviewMd,
        processGroup: handle.pid,
      });
      this.callbacks.onRunState(runId, "running", "reviewer");

      const cmdRes = await handle.result;

      flushLogs();

      if (controller.signal.aborted || cmdRes.cancelled) {
        this.finishCancelled(runId);

        return;
      }

      const parsedOutput = ReviewJsonReader.parse(cmdRes.stdout, {
        syntheticMergeBaseSha,
        realBaseSha: freshMr.baseSha,
        reviewMdStudioApplied: plan.reviewMdStudioApplied,
        sawPartialNotice,
      });

      if (cmdRes.exitCode !== 0 || parsedOutput === null) {
        const message =
          notices.slice(-4).join("\n") ||
          redactor.redact(cmdRes.stderr.trim().split(/\r?\n/).slice(-5).join("\n")) ||
          `kerpeten review exited with code ${cmdRes.exitCode}`;

        this.runRepo.markFailed(runId, cmdRes.exitCode === 2 ? "usage_error" : "cli_failed", message, cmdRes.exitCode);
        this.callbacks.onRunState(runId, "failed", "failed");

        return;
      }

      const verifiedAttribution: RunAttribution = {
        ...plan.attribution,
        configHash: startedRef.current?.configHash ?? plan.attribution.configHash,
      };

      const mismatch = this.checkAttributionMismatch(plan.attribution, parsedOutput.configFrom, startedRef.current);
      const diffFiles = await this.safeReadDiffFiles(project, mrNumber);

      const findingsWithSnippets: StoreFindingInput[] = await Promise.all(
        parsedOutput.findings.map(async (finding) => {
          const snippet = await this.snippets.read({
            repoDir: cached.cacheDir,
            baseSha: freshMr.baseSha,
            headSha: freshMr.headSha,
            file: finding.file,
            startLine: finding.startLine,
            endLine: finding.endLine,
          });

          let commentable = true;

          if (diffFiles !== null) {
            const fileDiff = diffFiles.get(finding.file);

            if (fileDiff === undefined || fileDiff.collapsed || fileDiff.tooLarge) {
              commentable = false;
            } else {
              commentable = new GitLabDiffLines(fileDiff.diff).hasRange(finding.startLine, finding.endLine);
            }
          }

          return { ...finding, snippet, commentable };
        }),
      );

      if (mismatch !== null) {
        this.runRepo.complete(runId, {
          state: "failed",
          exitCode: cmdRes.exitCode,
          configHash: verifiedAttribution.configHash,
          attribution: verifiedAttribution,
          failureReason: "attribution_mismatch",
          failureMessage: mismatch,
          reviewJson: parsedOutput.raw,
          findings: findingsWithSnippets,
          inputTokens: parsedOutput.inputTokens,
          outputTokens: parsedOutput.outputTokens,
        });
        emitStudioLog(`Attribution check failed: ${mismatch}`, "error");
        this.callbacks.onRunState(runId, "failed", "failed");

        return;
      }

      const finalState = parsedOutput.isPartial ? "partial" : "succeeded";

      this.runRepo.complete(runId, {
        state: finalState,
        exitCode: cmdRes.exitCode,
        configHash: verifiedAttribution.configHash,
        attribution: verifiedAttribution,
        failureReason: null,
        failureMessage: null,
        reviewJson: parsedOutput.raw,
        findings: findingsWithSnippets,
        inputTokens: parsedOutput.inputTokens,
        outputTokens: parsedOutput.outputTokens,
      });

      emitStudioLog(`Review completed (${finalState}): ${findingsWithSnippets.length} finding(s)`);
      this.callbacks.onRunState(runId, finalState, "complete");
    } catch (error) {
      if (controller.signal.aborted) {
        this.finishCancelled(runId);

        return;
      }

      const message = redactor.redact(error instanceof Error ? error.message : String(error));

      emitStudioLog(`Run failed: ${message}`, "error");
      this.runRepo.markFailed(runId, "execution_error", message);
      this.callbacks.onRunState(runId, "failed", "failed");
    } finally {
      this.runRepos.cleanup(runId);
    }
  }

  private checkAttributionMismatch(
    expected: RunAttribution,
    configFrom: string | null,
    started: ParsedStartedEvent | null,
  ): string | null {
    if (configFrom !== null && configFrom !== "base") {
      return `Expected Kerpeten to load config from base commit, but got config.from=${configFrom}`;
    }

    if (started === null) return null;

    if (started.provider !== undefined && started.provider !== expected.reviewer.provider) {
      return `Reviewer provider mismatch: expected ${expected.reviewer.provider}, ran ${started.provider}`;
    }

    if (started.model !== undefined && started.model !== expected.reviewer.model) {
      return `Reviewer model mismatch: expected ${expected.reviewer.model}, ran ${started.model}`;
    }

    if (started.judgeProvider !== undefined && started.judgeProvider !== expected.judge.provider) {
      return `Judge provider mismatch: expected ${expected.judge.provider}, ran ${started.judgeProvider}`;
    }

    if (started.judgeModel !== undefined && started.judgeModel !== expected.judge.model) {
      return `Judge model mismatch: expected ${expected.judge.model}, ran ${started.judgeModel}`;
    }

    return null;
  }

  private async safeReadDiffFiles(project: ProjectDetail, mrNumber: number) {
    try {
      const target = this.mrService.targetFor(project);
      const client = this.mrService.clientFor(target.platform);

      return await client.getDiffFiles(target, mrNumber);
    } catch {
      return null;
    }
  }

  private finishCancelled(runId: string): void {
    this.runRepo.markCancelled(runId);
    this.callbacks.onRunState(runId, "cancelled", "cancelled");
  }
}
