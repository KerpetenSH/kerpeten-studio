import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import type { InspectedRepository, ProjectInspector } from "./ProjectInspector.ts";

export interface ScanOptions {
  readonly maxDepth: number;
  readonly nested: boolean;
  readonly skipDirectories: readonly string[];
  readonly knownHosts?: { readonly github?: ReadonlySet<string>; readonly gitlab?: ReadonlySet<string> };
  readonly onFound?: (count: number) => void;
}

export interface ScanResult {
  readonly repositories: readonly InspectedRepository[];
  readonly problems: readonly string[];
}

export class RepositoryScanner {
  private readonly inspector: ProjectInspector;

  public constructor(inspector: ProjectInspector) {
    this.inspector = inspector;
  }

  public async scan(rootPath: string, options: ScanOptions): Promise<ScanResult> {
    const resolvedRoot = resolve(rootPath);
    const problems: string[] = [];

    if (!existsSync(resolvedRoot)) {
      return { repositories: [], problems: [`${resolvedRoot}: directory does not exist`] };
    }

    let realRoot: string;

    try {
      realRoot = realpathSync(resolvedRoot);
    } catch (error) {
      return {
        repositories: [],
        problems: [`${resolvedRoot}: ${error instanceof Error ? error.message : String(error)}`],
      };
    }

    const skip = new Set<string>(options.skipDirectories ?? []);
    const visitedDirs = new Set<string>([realRoot]);
    const candidateRepos: { readonly path: string; readonly isSubmodule: boolean; readonly isPrimary: boolean; readonly depth: number }[] = [];
    const queue: { readonly dir: string; readonly depth: number }[] = [{ dir: realRoot, depth: 0 }];

    while (queue.length > 0) {
      const current = queue.shift()!;
      const gitMarker = join(current.dir, ".git");
      let isRepo = false;
      let isSubmodule = false;
      let isPrimary = false;

      if (existsSync(gitMarker)) {
        try {
          const stat = lstatSync(gitMarker);

          if (stat.isDirectory()) {
            isRepo = true;
            isPrimary = true;
          } else if (stat.isFile()) {
            isRepo = true;
            isSubmodule = this.looksLikeSubmodule(gitMarker);
          }
        } catch (error) {
          problems.push(`${gitMarker}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      if (isRepo) {
        candidateRepos.push({ path: current.dir, isSubmodule, isPrimary, depth: current.depth });

        if (!options.nested) continue;
      }

      if (current.depth >= options.maxDepth) continue;

      let entries;

      try {
        entries = readdirSync(current.dir, { withFileTypes: true });
      } catch (error) {
        problems.push(`${current.dir}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }

      for (const entry of entries) {
        if (entry.isSymbolicLink() || !entry.isDirectory()) continue;

        if (entry.name === ".git" || skip.has(entry.name)) continue;

        const childPath = join(current.dir, entry.name);

        if (visitedDirs.has(childPath)) continue;

        visitedDirs.add(childPath);
        queue.push({ dir: childPath, depth: current.depth + 1 });
      }
    }

    candidateRepos.sort((a, b) => {
      if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;

      if (a.depth !== b.depth) return a.depth - b.depth;

      return a.path.localeCompare(b.path);
    });

    const concurrency = Math.min(4, Math.max(1, candidateRepos.length));
    const inspectedResults: (InspectedRepository | null)[] = new Array(candidateRepos.length).fill(null);
    let nextIndex = 0;

    const worker = async (): Promise<void> => {
      while (true) {
        const index = nextIndex;

        nextIndex += 1;

        if (index >= candidateRepos.length) return;

        const candidate = candidateRepos[index]!;

        inspectedResults[index] = await this.inspector.inspect(
          candidate.path,
          candidate.isSubmodule,
          options.knownHosts,
        );
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    const repositories: InspectedRepository[] = [];
    const seenCommonDirs = new Set<string>();

    for (let index = 0; index < candidateRepos.length; index += 1) {
      const candidate = candidateRepos[index]!;
      const inspected = inspectedResults[index] ?? null;

      if (inspected === null) {
        problems.push(`${candidate.path}: unable to inspect git repository`);
        continue;
      }

      if (seenCommonDirs.has(inspected.commonDir)) continue;

      seenCommonDirs.add(inspected.commonDir);
      repositories.push(inspected);
      options.onFound?.(repositories.length);
    }

    return { repositories, problems };
  }

  private looksLikeSubmodule(gitFile: string): boolean {
    try {
      const content = readFileSync(gitFile, "utf8");

      return content.includes("/modules/") || content.includes("\\modules\\");
    } catch {
      return false;
    }
  }
}
