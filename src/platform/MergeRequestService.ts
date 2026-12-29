import type {
  CachedDiscussions,
  ChangedFile,
  DiscussionThread,
  KnownPlatform,
  MergeRequestChanges,
  MergeRequestList,
  MergeRequestRecord,
  PatchOmission,
  ProjectDetail,
} from "../shared/types/api.ts";
import type { MergeRequestRepository, UpsertMergeRequestInput } from "../storage/MergeRequestRepository.ts";
import type { ReviewRunRepository } from "../storage/ReviewRunRepository.ts";
import {
  PlatformCallError,
  type PlatformClient,
  type PlatformDiffFile,
  type PlatformMergeRequest,
  type PlatformMergeRequestStats,
  type PlatformRepoTarget,
} from "./PlatformClient.ts";

interface StatsRead {
  readonly byNumber: ReadonlyMap<number, PlatformMergeRequestStats>;
  readonly problem: string | null;
}

interface CachedChanges {
  readonly files: readonly ChangedFile[];
  readonly fetchedAt: string;
}

interface CachedDiscussionEntry {
  readonly threads: readonly DiscussionThread[];
  readonly fetchedAt: string;
}

export class MergeRequestService {
  private static readonly CACHE_TTL_MS = 60_000;

  private static readonly DISCUSSIONS_CACHE_TTL_MS = 30_000;

  private static readonly KNOWN_HEAD_MAX_AGE_MS = 300_000;

  private static readonly CHANGES_CACHE_SIZE = 24;

  private static readonly DISCUSSIONS_CACHE_SIZE = 32;

  private readonly changes = new Map<string, CachedChanges>();

  private readonly discussions = new Map<string, CachedDiscussionEntry>();

  private readonly inFlightLists = new Map<string, Promise<MergeRequestList>>();

  private readonly inFlightChanges = new Map<string, Promise<MergeRequestChanges>>();

  private readonly inFlightDiscussions = new Map<string, Promise<DiscussionThread[]>>();

  private readonly inFlightDetails = new Map<string, Promise<PlatformMergeRequest>>();

  private readonly github: PlatformClient;

  private readonly gitlab: PlatformClient;

  private readonly mrRepo: MergeRequestRepository;

  private readonly runRepo: ReviewRunRepository;

  public constructor(
    github: PlatformClient,
    gitlab: PlatformClient,
    mrRepo: MergeRequestRepository,
    runRepo: ReviewRunRepository,
  ) {
    this.github = github;
    this.gitlab = gitlab;
    this.mrRepo = mrRepo;
    this.runRepo = runRepo;
  }

  public clientFor(platform: KnownPlatform): PlatformClient {
    return platform === "github" ? this.github : this.gitlab;
  }

  public targetFor(project: ProjectDetail): PlatformRepoTarget {
    const platform = project.effectivePlatform;

    if (platform === "unknown" || project.host === null || project.remotePath === null) {
      throw new PlatformCallError("Project remote platform or host is not configured", 400);
    }

    return {
      platform,
      host: project.host,
      path: project.remotePath,
    };
  }

  public getCachedOpen(project: ProjectDetail): MergeRequestList {
    const state = this.mrRepo.listState(project.id);

    if (state === null) {
      return {
        items: [],
        fetchedAt: null,
        stale: true,
        problem: null,
        sizeProblem: null,
      };
    }

    const fresh = Date.now() - Date.parse(state.fetchedAt) < MergeRequestService.CACHE_TTL_MS;

    return {
      items: this.openItems(project.id),
      fetchedAt: state.fetchedAt,
      stale: !fresh,
      problem: null,
      sizeProblem: state.sizeProblem,
    };
  }

  public async listOpen(project: ProjectDetail, forceRefresh: boolean): Promise<MergeRequestList> {
    const state = this.mrRepo.listState(project.id);
    const fresh =
      !forceRefresh && state !== null && Date.now() - Date.parse(state.fetchedAt) < MergeRequestService.CACHE_TTL_MS;

    if (fresh) {
      return {
        items: this.openItems(project.id),
        fetchedAt: state.fetchedAt,
        stale: false,
        problem: null,
        sizeProblem: state.sizeProblem,
      };
    }

    if (!forceRefresh) {
      const pending = this.inFlightLists.get(project.id);

      if (pending !== undefined) return pending;
    }

    const promise = this.fetchOpenList(project, state);

    this.inFlightLists.set(project.id, promise);

    try {
      return await promise;
    } finally {
      if (this.inFlightLists.get(project.id) === promise) this.inFlightLists.delete(project.id);
    }
  }

  public async fetchFreshDetail(project: ProjectDetail, number: number): Promise<PlatformMergeRequest> {
    const key = `${project.id}:${number}`;
    const pending = this.inFlightDetails.get(key);

    if (pending !== undefined) return pending;

    const promise = this.loadFreshDetail(project, number);

    this.inFlightDetails.set(key, promise);

    try {
      return await promise;
    } finally {
      if (this.inFlightDetails.get(key) === promise) this.inFlightDetails.delete(key);
    }
  }

  public getCachedChanges(project: ProjectDetail, number: number): MergeRequestChanges | null {
    const mr = this.mrRepo.getOne(project.id, number, (pid, num) => this.runRepo.getLatestForMr(pid, num));

    if (mr === null) return null;

    const stored = this.mrRepo.getCachedChanges(project.id, number);

    if (stored === null) return null;

    const baseMatches = mr.baseSha === null || stored.baseSha === null || stored.baseSha === mr.baseSha;

    if (stored.headSha !== mr.headSha || stored.targetBranch !== mr.targetBranch || !baseMatches) {
      return null;
    }

    return {
      mr,
      files: stored.files,
      fetchedAt: stored.fetchedAt,
      stale: true,
    };
  }

  public async getChanges(project: ProjectDetail, number: number, refresh: boolean): Promise<MergeRequestChanges> {
    const key = `${project.id}:${number}`;

    if (!refresh) {
      const pending = this.inFlightChanges.get(key);

      if (pending !== undefined) return pending;
    }

    const promise = this.loadChanges(project, number, refresh);

    this.inFlightChanges.set(key, promise);

    try {
      return await promise;
    } finally {
      if (this.inFlightChanges.get(key) === promise) this.inFlightChanges.delete(key);
    }
  }

  public getCachedDiscussions(projectId: string, number: number): CachedDiscussions {
    const key = `${projectId}:${number}`;
    const entry = this.discussions.get(key);

    if (entry === undefined) {
      return { threads: [], fetchedAt: null, stale: true };
    }

    const fresh = Date.now() - Date.parse(entry.fetchedAt) < MergeRequestService.DISCUSSIONS_CACHE_TTL_MS;

    return {
      threads: entry.threads,
      fetchedAt: entry.fetchedAt,
      stale: !fresh,
    };
  }

  public async getDiscussions(project: ProjectDetail, number: number, refresh = false): Promise<DiscussionThread[]> {
    const key = `${project.id}:${number}`;

    if (!refresh) {
      const cached = this.discussions.get(key);

      if (cached !== undefined && Date.now() - Date.parse(cached.fetchedAt) < MergeRequestService.DISCUSSIONS_CACHE_TTL_MS) {
        this.rememberDiscussions(key, cached);

        return [...cached.threads];
      }

      const pending = this.inFlightDiscussions.get(key);

      if (pending !== undefined) return pending;
    }

    const promise = this.loadDiscussions(project, number, key);

    this.inFlightDiscussions.set(key, promise);

    try {
      return await promise;
    } finally {
      if (this.inFlightDiscussions.get(key) === promise) this.inFlightDiscussions.delete(key);
    }
  }

  public invalidateDiscussions(projectId: string, number: number): void {
    this.discussions.delete(`${projectId}:${number}`);
  }

  private async fetchOpenList(
    project: ProjectDetail,
    previousState: { readonly fetchedAt: string; readonly sizeProblem: string | null } | null,
  ): Promise<MergeRequestList> {
    try {
      const target = this.targetFor(project);
      const client = this.clientFor(target.platform);
      const [listed, stats] = await Promise.all([client.listOpen(target), this.readStats(client, target)]);
      const fetchedAt = new Date().toISOString();

      this.mrRepo.replaceOpenForProject(
        project.id,
        listed.map((mr) => this.toUpsert(project.id, this.withSize(mr, stats.byNumber.get(mr.number)), fetchedAt)),
        fetchedAt,
        stats.problem,
      );

      return { items: this.openItems(project.id), fetchedAt, stale: false, problem: null, sizeProblem: stats.problem };
    } catch (error) {
      return {
        items: this.openItems(project.id),
        fetchedAt: previousState?.fetchedAt ?? null,
        stale: true,
        problem: error instanceof Error ? error.message : String(error),
        sizeProblem: previousState?.sizeProblem ?? null,
      };
    }
  }

  private async loadFreshDetail(project: ProjectDetail, number: number): Promise<PlatformMergeRequest> {
    const target = this.targetFor(project);
    const client = this.clientFor(target.platform);
    const detail = await client.getMergeRequest(target, number);

    this.mrRepo.upsertOne(this.toUpsert(project.id, detail, new Date().toISOString()));

    return detail;
  }

  private async loadChanges(project: ProjectDetail, number: number, refresh: boolean): Promise<MergeRequestChanges> {
    const target = this.targetFor(project);
    const client = this.clientFor(target.platform);
    const stored = this.mrRepo.getCachedChanges(project.id, number);
    const hasMemoryForMr = this.hasMemoryChangesForMr(project.id, number);

    if (!refresh && (stored !== null || hasMemoryForMr)) {
      let before = await this.fetchFreshDetail(project, number);
      const cached = this.lookupCachedChanges(project.id, before, stored);

      if (cached !== undefined) {
        this.remember(this.changesKey(project.id, before), cached);

        return this.toChanges(project.id, number, cached);
      }

      let files = await client.getDiffFiles(target, number);
      let after = await this.fetchFreshDetail(project, number);

      if (after.headSha !== before.headSha) {
        before = after;
        files = await client.getDiffFiles(target, number);
        after = await this.fetchFreshDetail(project, number);

        if (after.headSha !== before.headSha) {
          throw new PlatformCallError(`MR #${number} is receiving new commits; try again`, 409);
        }
      }

      return this.finalizeChanges(project.id, number, after, files);
    }

    const known = this.mrRepo.getOne(project.id, number, () => null);
    const canAnchor =
      known !== null &&
      known.headSha !== "" &&
      Date.now() - Date.parse(known.fetchedAt) < MergeRequestService.KNOWN_HEAD_MAX_AGE_MS;

    if (canAnchor) {
      let files = await client.getDiffFiles(target, number);
      let after = await this.fetchFreshDetail(project, number);
      const baseMatches = known.baseSha === null || after.baseSha === known.baseSha;
      const anchored = after.headSha === known.headSha && after.targetBranch === known.targetBranch && baseMatches;

      if (!anchored) {
        const before = after;

        files = await client.getDiffFiles(target, number);
        after = await this.fetchFreshDetail(project, number);

        if (after.headSha !== before.headSha) {
          throw new PlatformCallError(`MR #${number} is receiving new commits; try again`, 409);
        }
      }

      return this.finalizeChanges(project.id, number, after, files);
    }

    let before = await this.fetchFreshDetail(project, number);
    let files = await client.getDiffFiles(target, number);
    let after = await this.fetchFreshDetail(project, number);

    if (after.headSha !== before.headSha) {
      before = after;
      files = await client.getDiffFiles(target, number);
      after = await this.fetchFreshDetail(project, number);

      if (after.headSha !== before.headSha) {
        throw new PlatformCallError(`MR #${number} is receiving new commits; try again`, 409);
      }
    }

    return this.finalizeChanges(project.id, number, after, files);
  }

  private async loadDiscussions(project: ProjectDetail, number: number, key: string): Promise<DiscussionThread[]> {
    const target = this.targetFor(project);
    const client = this.clientFor(target.platform);
    const threads = await client.getDiscussions(target, number);

    this.rememberDiscussions(key, { threads, fetchedAt: new Date().toISOString() });

    return threads;
  }

  private finalizeChanges(
    projectId: string,
    number: number,
    mr: PlatformMergeRequest,
    files: ReadonlyMap<string, PlatformDiffFile>,
  ): MergeRequestChanges {
    const entry: CachedChanges = {
      files: [...files.values()].map((file) => this.toChangedFile(file)),
      fetchedAt: new Date().toISOString(),
    };

    this.saveCountedSize(projectId, mr, entry.files);
    this.remember(this.changesKey(projectId, mr), entry);
    this.mrRepo.saveCachedChanges({
      projectId,
      number,
      headSha: mr.headSha,
      baseSha: mr.baseSha,
      targetBranch: mr.targetBranch,
      additions: mr.additions,
      deletions: mr.deletions,
      changedFiles: mr.changedFiles,
      files: entry.files,
      fetchedAt: entry.fetchedAt,
    });

    return this.toChanges(projectId, number, entry);
  }

  private lookupCachedChanges(
    projectId: string,
    mr: PlatformMergeRequest,
    stored: ReturnType<MergeRequestRepository["getCachedChanges"]>,
  ): CachedChanges | undefined {
    const fromMemory = this.changes.get(this.changesKey(projectId, mr));

    if (fromMemory !== undefined) return fromMemory;

    if (
      stored !== null &&
      stored.headSha === mr.headSha &&
      stored.baseSha === mr.baseSha &&
      stored.targetBranch === mr.targetBranch &&
      stored.additions === mr.additions &&
      stored.deletions === mr.deletions &&
      stored.changedFiles === mr.changedFiles
    ) {
      return { files: stored.files, fetchedAt: stored.fetchedAt };
    }

    return undefined;
  }

  private hasMemoryChangesForMr(projectId: string, number: number): boolean {
    const prefix = `${JSON.stringify([projectId, number]).slice(0, -1)},`;

    for (const key of this.changes.keys()) {
      if (key.startsWith(prefix)) return true;
    }

    return false;
  }

  private openItems(projectId: string): MergeRequestRecord[] {
    const latestByMr = this.runRepo.getLatestByProject(projectId);

    return this.mrRepo.listOpenForProject(projectId, (_pid, num) => latestByMr.get(num) ?? null);
  }

  private async readStats(client: PlatformClient, target: PlatformRepoTarget): Promise<StatsRead> {
    try {
      return { byNumber: await client.listOpenStats(target), problem: null };
    } catch (error) {
      return { byNumber: new Map(), problem: error instanceof Error ? error.message : String(error) };
    }
  }

  private withSize(mr: PlatformMergeRequest, stats: PlatformMergeRequestStats | undefined): PlatformMergeRequest {
    if (stats === undefined || stats.headSha !== mr.headSha) return mr;

    return {
      ...mr,
      baseSha: mr.baseSha ?? stats.baseSha,
      additions: stats.additions,
      deletions: stats.deletions,
      changedFiles: stats.changedFiles,
    };
  }

  private toUpsert(projectId: string, mr: PlatformMergeRequest, fetchedAt: string): UpsertMergeRequestInput {
    const complete = mr.additions !== null && mr.deletions !== null && mr.changedFiles !== null;

    return {
      projectId,
      number: mr.number,
      title: mr.title,
      description: mr.description,
      author: mr.author,
      state: mr.state,
      draft: mr.draft,
      sourceBranch: mr.sourceBranch,
      targetBranch: mr.targetBranch,
      headSha: mr.headSha,
      baseSha: mr.baseSha,
      webUrl: mr.webUrl,
      additions: mr.additions,
      deletions: mr.deletions,
      changedFiles: mr.changedFiles,
      detailsHeadSha: complete ? mr.headSha : null,
      platformUpdatedAt: mr.updatedAt,
      fetchedAt,
    };
  }

  private changesKey(projectId: string, mr: PlatformMergeRequest): string {
    return JSON.stringify([
      projectId,
      mr.number,
      mr.headSha,
      mr.baseSha,
      mr.targetBranch,
      mr.additions,
      mr.deletions,
      mr.changedFiles,
    ]);
  }

  private remember(key: string, entry: CachedChanges): void {
    this.changes.delete(key);
    this.changes.set(key, entry);

    if (this.changes.size > MergeRequestService.CHANGES_CACHE_SIZE) {
      const oldest = this.changes.keys().next().value;

      if (oldest !== undefined) this.changes.delete(oldest);
    }
  }

  private rememberDiscussions(key: string, entry: CachedDiscussionEntry): void {
    this.discussions.delete(key);
    this.discussions.set(key, entry);

    if (this.discussions.size > MergeRequestService.DISCUSSIONS_CACHE_SIZE) {
      const oldest = this.discussions.keys().next().value;

      if (oldest !== undefined) this.discussions.delete(oldest);
    }
  }

  private toChangedFile(file: PlatformDiffFile): ChangedFile {
    const omitted: PatchOmission | null = file.binary
      ? "binary"
      : file.tooLarge
        ? "too_large"
        : file.collapsed
          ? "collapsed"
          : file.diff === ""
            ? "no_text"
            : null;

    return {
      path: file.newPath,
      oldPath: file.oldPath === file.newPath ? null : file.oldPath,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      patch: omitted === null ? file.diff : null,
      omitted,
    };
  }

  private saveCountedSize(projectId: string, mr: PlatformMergeRequest, files: readonly ChangedFile[]): void {
    if (mr.changedFiles !== files.length) return;

    let additions = 0;
    let deletions = 0;

    for (const file of files) {
      if (file.additions === null || file.deletions === null) return;

      additions += file.additions;
      deletions += file.deletions;
    }

    this.mrRepo.saveSize(projectId, mr.number, mr.headSha, { additions, deletions, changedFiles: files.length });
  }

  private toChanges(projectId: string, number: number, entry: CachedChanges): MergeRequestChanges {
    const mr = this.mrRepo.getOne(projectId, number, (pid, num) => this.runRepo.getLatestForMr(pid, num));

    if (mr === null) throw new PlatformCallError(`MR #${number} not found`, 404);

    return { mr, files: entry.files, fetchedAt: entry.fetchedAt, stale: false };
  }
}
