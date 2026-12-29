import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export class DataPaths {
  public readonly dataDir: string;

  public readonly configDir: string;

  public readonly dbPath: string;

  public readonly lockPath: string;

  public readonly reposDir: string;

  public readonly runsDir: string;

  public readonly secretsPath: string;

  public constructor(overrideDataDir?: string) {
    const home = homedir();
    const xdgData = process.env.XDG_DATA_HOME ?? join(home, ".local", "share");
    const xdgConfig = process.env.XDG_CONFIG_HOME ?? join(home, ".config");

    this.dataDir = overrideDataDir ? resolve(overrideDataDir) : join(xdgData, "kerpeten-studio");
    this.configDir = overrideDataDir ? join(this.dataDir, "config") : join(xdgConfig, "kerpeten-studio");
    this.dbPath = join(this.dataDir, "studio.db");
    this.lockPath = join(this.dataDir, "studio.lock");
    this.reposDir = join(this.dataDir, "repos");
    this.runsDir = join(this.dataDir, "runs");
    this.secretsPath = join(this.configDir, "secrets.json");
  }

  public ensureDirectories(): void {
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    mkdirSync(this.configDir, { recursive: true, mode: 0o700 });
    mkdirSync(this.reposDir, { recursive: true, mode: 0o700 });
    mkdirSync(this.runsDir, { recursive: true, mode: 0o700 });
  }
}
