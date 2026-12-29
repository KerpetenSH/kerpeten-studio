import type { MrCommit, ChangedFileStatus, DiscussionThread, KnownPlatform } from "../shared/types/api.ts";

export interface PlatformRepoTarget {
  readonly platform: KnownPlatform;
  readonly host: string;
  readonly path: string;
}

export interface PlatformMergeRequest {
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
  readonly startSha: string | null;
  readonly webUrl: string;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly changedFiles: number | null;
  readonly updatedAt: string;
}

export interface PlatformDiffFile {
  readonly oldPath: string;
  readonly newPath: string;
  readonly diff: string;
  readonly collapsed: boolean;
  readonly tooLarge: boolean;
  readonly status: ChangedFileStatus;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly binary: boolean;
}

export interface PlatformMergeRequestStats {
  readonly headSha: string;
  readonly baseSha: string | null;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
}

export interface PlatformLineCommentInput {
  readonly headSha: string;
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly body: string;
}

export interface PlatformPostOutcome {
  readonly state: "posted" | "failed" | "unknown";
  readonly kind: "line" | "general";
  readonly ref: string | null;
  readonly url: string | null;
  readonly error: string | null;
}

export interface PlatformClient {
  listOpen(target: PlatformRepoTarget): Promise<PlatformMergeRequest[]>;
  listOpenStats(target: PlatformRepoTarget): Promise<ReadonlyMap<number, PlatformMergeRequestStats>>;
  getMergeRequest(target: PlatformRepoTarget, number: number): Promise<PlatformMergeRequest>;
  getCommits(target: PlatformRepoTarget, number: number): Promise<MrCommit[]>;
  getDiscussions(target: PlatformRepoTarget, number: number): Promise<DiscussionThread[]>;
  getDiffFiles(target: PlatformRepoTarget, number: number): Promise<Map<string, PlatformDiffFile>>;
  postLineComment(
    target: PlatformRepoTarget,
    number: number,
    input: PlatformLineCommentInput,
  ): Promise<PlatformPostOutcome>;
  postGeneralComment(target: PlatformRepoTarget, number: number, body: string): Promise<PlatformPostOutcome>;
  account(host: string): Promise<string | null>;
}

export class PlatformCallError extends Error {
  public readonly statusCode: number;

  public constructor(message: string, statusCode = 502) {
    super(message);
    this.statusCode = statusCode;
  }
}
