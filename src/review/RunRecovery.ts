import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CommandRunner } from "../process/CommandRunner.ts";
import type { ReviewRunRepository } from "../storage/ReviewRunRepository.ts";

export class RunRecovery {
  private readonly runsDir: string;

  private readonly runRepo: ReviewRunRepository;

  public constructor(runsDir: string, runRepo: ReviewRunRepository) {
    this.runsDir = runsDir;
    this.runRepo = runRepo;
  }

  public recover(): void {
    const active = this.runRepo.listActive();

    for (const run of active) {
      if (run.processGroup !== null && run.processGroup > 0) {
        this.killIfMatchingEnv(run.processGroup, run.id);
      }

      this.runRepo.markInterrupted(run.id);
    }

    if (!existsSync(this.runsDir)) return;

    try {
      for (const entry of readdirSync(this.runsDir)) {
        rmSync(join(this.runsDir, entry), { recursive: true, force: true });
      }
    } catch {
      return;
    }
  }

  private killIfMatchingEnv(pid: number, runId: string): void {
    const envPath = `/proc/${pid}/environ`;

    if (!existsSync(envPath)) return;

    try {
      const content = readFileSync(envPath, "utf8");

      if (content.includes(`KERPETEN_STUDIO_RUN=${runId}`)) {
        CommandRunner.killProcessGroup(pid, true);
      }
    } catch {
      return;
    }
  }
}
