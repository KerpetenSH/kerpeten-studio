import type { Database } from "bun:sqlite";
import type { StudioSettings } from "../shared/types/api.ts";

export const DEFAULT_SKIP_DIRECTORIES: readonly string[] = [
  "node_modules",
  ".worktrees",
  "dist",
  "build",
  "target",
  ".gradle",
  ".venv",
  "vendor",
  ".cache",
  ".idea",
  "out",
  ".next",
  "Pods",
];

const DEFAULT_SETTINGS: StudioSettings = {
  theme: "dark",
  kerpetenBin: null,
  windowRenderer: null,
  skipDirectories: [...DEFAULT_SKIP_DIRECTORIES],
};

export class SettingsRepository {
  private readonly db: Database;

  public constructor(db: Database) {
    this.db = db;
  }

  public getAll(): StudioSettings {
    const rows = this.db.query<{ key: string; value_json: string }, []>("SELECT key, value_json FROM settings").all();
    const map = new Map<string, unknown>();

    for (const row of rows) {
      try {
        map.set(row.key, JSON.parse(row.value_json));
      } catch {
        continue;
      }
    }

    const theme = map.get("theme") === "light" ? "light" : "dark";
    const kerpetenBin = typeof map.get("kerpeten_bin") === "string" ? (map.get("kerpeten_bin") as string) : null;
    const windowRenderer =
      typeof map.get("window_renderer") === "string" ? (map.get("window_renderer") as string) : null;
    const skipRaw = map.get("skip_directories");
    const skipDirectories =
      Array.isArray(skipRaw) && skipRaw.every((item) => typeof item === "string")
        ? (skipRaw as string[])
        : [...DEFAULT_SETTINGS.skipDirectories];

    return {
      theme,
      kerpetenBin,
      windowRenderer,
      skipDirectories,
    };
  }

  public patch(partial: Partial<StudioSettings>): StudioSettings {
    const upsert = this.db.prepare(
      "INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
    );

    if (partial.theme !== undefined) {
      upsert.run("theme", JSON.stringify(partial.theme === "light" ? "light" : "dark"));
    }

    if (partial.kerpetenBin !== undefined) {
      upsert.run("kerpeten_bin", JSON.stringify(partial.kerpetenBin));
    }

    if (partial.windowRenderer !== undefined) {
      upsert.run("window_renderer", JSON.stringify(partial.windowRenderer));
    }

    if (partial.skipDirectories !== undefined) {
      const cleaned = partial.skipDirectories.map((item) => item.trim()).filter((item) => item.length > 0);

      upsert.run("skip_directories", JSON.stringify(cleaned));
    }

    return this.getAll();
  }
}
