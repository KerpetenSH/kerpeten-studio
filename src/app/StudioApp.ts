import { dirname, join, resolve } from "node:path";
import manifest from "../../package.json";
import { CommentPoster } from "../comments/CommentPoster.ts";
import { ConfigValidator } from "../defaults/ConfigValidator.ts";
import { EffectiveSetupResolver } from "../defaults/EffectiveSetupResolver.ts";
import { GitHubClient } from "../platform/GitHubClient.ts";
import { GitLabClient } from "../platform/GitLabClient.ts";
import { MergeRequestService } from "../platform/MergeRequestService.ts";
import { CommandRunner } from "../process/CommandRunner.ts";
import { ProjectInspector } from "../projects/ProjectInspector.ts";
import { RepositoryScanner } from "../projects/RepositoryScanner.ts";
import { KerpetenCli } from "../review/KerpetenCli.ts";
import { RepositoryCache } from "../review/RepositoryCache.ts";
import { ReviewRunner } from "../review/ReviewRunner.ts";
import { RunRecovery } from "../review/RunRecovery.ts";
import { RunRepository } from "../review/RunRepository.ts";
import { SnippetReader } from "../review/SnippetReader.ts";
import { EventHub } from "../server/EventHub.ts";
import { HttpServer } from "../server/HttpServer.ts";
import { StaticAssets } from "../server/StaticAssets.ts";
import { StudioDatabase } from "../storage/Database.ts";
import { DefaultsRepository } from "../storage/DefaultsRepository.ts";
import { MergeRequestRepository } from "../storage/MergeRequestRepository.ts";
import { PostedCommentRepository } from "../storage/PostedCommentRepository.ts";
import { ProjectRepository } from "../storage/ProjectRepository.ts";
import { ReviewRunRepository } from "../storage/ReviewRunRepository.ts";
import { SecretStore } from "../storage/SecretStore.ts";
import { SettingsRepository } from "../storage/SettingsRepository.ts";
import { WindowLauncher } from "../window/WindowLauncher.ts";
import { DataPaths } from "./DataPaths.ts";
import { Doctor } from "./Doctor.ts";
import { InstanceLock } from "./InstanceLock.ts";

export interface StudioStartOptions {
  readonly mode: "window" | "browser" | "headless";
  readonly port: number;
  readonly dataDir?: string;
  readonly entryArgv: readonly string[];
}

export class StudioApp {
  public static readonly VERSION: string = manifest.version;

  public readonly paths: DataPaths;

  public readonly db: StudioDatabase;

  public readonly lock: InstanceLock;

  public readonly runner: CommandRunner;

  public readonly events: EventHub;

  public readonly settingsRepo: SettingsRepository;

  public readonly projectRepo: ProjectRepository;

  public readonly defaultsRepo: DefaultsRepository;

  public readonly mrRepo: MergeRequestRepository;

  public readonly runRepo: ReviewRunRepository;

  public readonly commentRepo: PostedCommentRepository;

  public readonly secrets: SecretStore;

  public readonly kerpeten: KerpetenCli;

  public readonly doctor: Doctor;

  public readonly server: HttpServer;

  public readonly reviewRunner: ReviewRunner;

  public readonly windowLauncher: WindowLauncher;

  private readonly assets: StaticAssets;

  private shuttingDown = false;

  public constructor(options: { readonly port: number; readonly dataDir?: string }) {
    this.paths = new DataPaths(options.dataDir);
    this.paths.ensureDirectories();
    this.db = new StudioDatabase(this.paths.dbPath);
    this.lock = new InstanceLock(this.paths.lockPath);
    this.runner = new CommandRunner();
    this.events = new EventHub();
    this.assets = new StaticAssets();

    this.settingsRepo = new SettingsRepository(this.db.sqlite);
    this.projectRepo = new ProjectRepository(this.db.sqlite);
    this.defaultsRepo = new DefaultsRepository(this.db.sqlite);
    this.mrRepo = new MergeRequestRepository(this.db.sqlite);
    this.runRepo = new ReviewRunRepository(this.db.sqlite);
    this.commentRepo = new PostedCommentRepository(this.db.sqlite);
    this.secrets = new SecretStore(this.paths.secretsPath);

    this.kerpeten = new KerpetenCli(this.runner, this.settingsRepo);
    this.doctor = new Doctor(this.runner, this.kerpeten, StudioApp.VERSION);

    const inspector = new ProjectInspector(this.runner);
    const scanner = new RepositoryScanner(inspector);
    const github = new GitHubClient(this.runner);
    const gitlab = new GitLabClient(this.runner);
    const mrService = new MergeRequestService(github, gitlab, this.mrRepo, this.runRepo);
    const resolver = new EffectiveSetupResolver(inspector);
    const configValidator = new ConfigValidator(this.runner, this.kerpeten, this.secrets);
    const cache = new RepositoryCache(this.paths.reposDir, this.runner);
    const runRepos = new RunRepository(this.paths.runsDir, this.runner);
    const snippets = new SnippetReader(this.runner);

    this.reviewRunner = new ReviewRunner({
      runner: this.runner,
      kerpeten: this.kerpeten,
      mrService,
      cache,
      runRepos,
      resolver,
      defaultsRepo: this.defaultsRepo,
      runRepo: this.runRepo,
      secrets: this.secrets,
      snippets,
      callbacks: {
        onRunState: (runId, state, phase) => this.events.emit({ type: "run.state", runId, state, phase }),
        onRunLogs: (runId, lines) => this.events.emit({ type: "run.log", runId, lines }),
      },
    });

    const commentPoster = new CommentPoster(mrService, this.runRepo, this.commentRepo, (comment) => {
      this.events.emit({ type: "comment.updated", comment });
    });

    this.windowLauncher = new WindowLauncher(this.settingsRepo);

    this.server = new HttpServer({
      appVersion: StudioApp.VERSION,
      port: options.port,
      assets: this.assets,
      events: this.events,
      lock: this.lock,
      doctor: this.doctor,
      settingsRepo: this.settingsRepo,
      projectRepo: this.projectRepo,
      defaultsRepo: this.defaultsRepo,
      mrRepo: this.mrRepo,
      runRepo: this.runRepo,
      commentRepo: this.commentRepo,
      secrets: this.secrets,
      scanner,
      mrService,
      resolver,
      configValidator,
      kerpeten: this.kerpeten,
      reviewRunner: this.reviewRunner,
      cache,
      snippets,
      commentPoster,
      onOpenWindowRequested: () => {
        void this.openWindow(this.currentEntryArgv);
      },
      onOpenExternalUrl: (url) => {
        this.windowLauncher.openInBrowser(url);
      },
    });
  }

  private currentEntryArgv: readonly string[] = [];

  public async start(options: StudioStartOptions): Promise<{ readonly port: number; readonly url: string }> {
    this.currentEntryArgv = options.entryArgv;

    if (options.mode !== "headless") {
      const existing = await this.lock.probeExisting();

      if (existing !== null) {
        await fetch(`http://127.0.0.1:${existing.port}/api/window`, {
          method: "POST",
          headers: { "x-studio-lock-secret": existing.secret },
        }).catch(() => {});
        this.db.close();
        process.exit(0);
      }
    }

    new RunRecovery(this.paths.runsDir, this.runRepo).recover();
    await this.assets.load();
    const port = this.server.start();

    if (options.mode !== "headless") {
      this.lock.acquire(port);
    }

    const startUrl = this.issueStartUrl();

    if (options.mode === "headless") {
      process.stdout.write(`${JSON.stringify({ url: startUrl, port, origin: this.server.origin })}\n`);
    } else if (options.mode === "browser") {
      this.windowLauncher.openInBrowser(startUrl);
      process.stdout.write(`Kerpeten Studio listening at ${startUrl}\n`);
    } else {
      await this.openWindow(options.entryArgv);
    }

    return { port, url: startUrl };
  }

  public issueStartUrl(): string {
    const nonce = this.server.sessionGuard.issueNonce();

    return `${this.server.origin}/?token=${nonce}`;
  }

  public async shutdown(): Promise<void> {
    if (this.shuttingDown) return;

    this.shuttingDown = true;
    this.windowLauncher.close();
    this.events.closeAll();
    this.server.stop();
    this.lock.release();
    this.db.close();
  }

  private async openWindow(entryArgv: readonly string[]): Promise<void> {
    const iconPath = resolve(dirname(import.meta.dir), "..", "src", "ui", "favicon.svg");

    await this.windowLauncher.launch({
      issueStartUrl: () => this.issueStartUrl(),
      origin: this.server.origin,
      iconPath,
      entryArgv,
      onAllClosed: () => {
        void this.handleWindowClosed();
      },
    });
  }

  private async handleWindowClosed(): Promise<void> {
    this.reviewRunner.cancelQueuedOnly();

    if (this.reviewRunner.activeCount > 0) {
      await this.reviewRunner.waitForActive();
    }

    await this.shutdown();
    process.exit(0);
  }
}
