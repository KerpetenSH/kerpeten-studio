import type { Database } from "bun:sqlite";
import type {
  ConfigMode,
  KnownPlatform,
  McpMode,
  PlatformKind,
  ProjectDetail,
  ProjectInspection,
  ProjectSettings,
  ProjectSummary,
  ReviewMdMode,
  RootRecord,
  SkillsMode,
  TrustedEndpoint,
} from "../shared/types/api.ts";

interface RootRow {
  readonly id: string;
  readonly path: string;
  readonly max_depth: number;
  readonly nested: number;
  readonly last_scan_at: string | null;
  readonly last_scan_problems_json: string;
  readonly created_at: string;
}

interface ProjectRow {
  readonly id: string;
  readonly root_id: string | null;
  readonly path: string;
  readonly common_dir: string;
  readonly name: string;
  readonly platform: PlatformKind;
  readonly platform_override: KnownPlatform | null;
  readonly host: string | null;
  readonly remote_path: string | null;
  readonly default_branch: string | null;
  readonly current_branch: string | null;
  readonly is_shallow: number;
  readonly is_partial: number;
  readonly is_submodule: number;
  readonly inspection_json: string;
  readonly hidden: number;
  readonly missing: number;
  readonly scanned_at: string;
  readonly open_mr_count: number | null;
  readonly has_fetched_mrs: number;
  readonly ps_config_mode: ConfigMode | null;
  readonly ps_review_md_mode: ReviewMdMode | null;
  readonly ps_skills_mode: SkillsMode | null;
  readonly ps_mcp_mode: McpMode | null;
}

interface ProjectSettingsRow {
  readonly project_id: string;
  readonly config_mode: ConfigMode;
  readonly config_override_yaml: string | null;
  readonly review_md_mode: ReviewMdMode;
  readonly skills_mode: SkillsMode;
  readonly mcp_mode: McpMode;
  readonly updated_at: string;
}

interface TrustedEndpointRow {
  readonly project_id: string;
  readonly variable: string;
  readonly url: string;
  readonly created_at: string;
}

export interface UpsertProjectInput {
  readonly rootId: string | null;
  readonly path: string;
  readonly commonDir: string;
  readonly name: string;
  readonly platform: PlatformKind;
  readonly host: string | null;
  readonly remotePath: string | null;
  readonly defaultBranch: string | null;
  readonly currentBranch: string | null;
  readonly isShallow: boolean;
  readonly isPartial: boolean;
  readonly isSubmodule: boolean;
  readonly inspection: ProjectInspection;
  readonly scannedAt: string;
}

export interface StudioDefaultsPresence {
  readonly hasConfig: boolean;
  readonly hasReviewMd: boolean;
  readonly hasSkills: boolean;
  readonly hasMcp: boolean;
}

export class ProjectRepository {
  private readonly db: Database;

  public constructor(db: Database) {
    this.db = db;
  }

  public listRoots(): RootRecord[] {
    const rows = this.db.query<RootRow, []>("SELECT * FROM roots ORDER BY created_at ASC").all();

    return rows.map((row) => this.toRoot(row));
  }

  public getRoot(id: string): RootRecord | null {
    const row = this.db.query<RootRow, [string]>("SELECT * FROM roots WHERE id = ?").get(id);

    return row === null ? null : this.toRoot(row);
  }

  public getRootByPath(path: string): RootRecord | null {
    const row = this.db.query<RootRow, [string]>("SELECT * FROM roots WHERE path = ?").get(path);

    return row === null ? null : this.toRoot(row);
  }

  public createRoot(input: { readonly path: string; readonly maxDepth: number; readonly nested: boolean }): RootRecord {
    const id = Bun.randomUUIDv7();
    const now = new Date().toISOString();

    this.db
      .prepare("INSERT INTO roots (id, path, max_depth, nested, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, input.path, input.maxDepth, input.nested ? 1 : 0, now);

    return this.getRoot(id)!;
  }

  public updateRoot(id: string, patch: { readonly maxDepth?: number; readonly nested?: boolean }): RootRecord | null {
    const existing = this.getRoot(id);

    if (existing === null) return null;

    const maxDepth = patch.maxDepth ?? existing.maxDepth;
    const nested = patch.nested ?? existing.nested;

    this.db
      .prepare("UPDATE roots SET max_depth = ?, nested = ? WHERE id = ?")
      .run(maxDepth, nested ? 1 : 0, id);

    return this.getRoot(id);
  }

  public recordRootScan(id: string, scannedAt: string, problems: readonly string[]): void {
    this.db
      .prepare("UPDATE roots SET last_scan_at = ?, last_scan_problems_json = ? WHERE id = ?")
      .run(scannedAt, JSON.stringify(problems), id);
  }

  public deleteRoot(id: string): boolean {
    const info = this.db.prepare("DELETE FROM roots WHERE id = ?").run(id);

    return info.changes > 0;
  }

  public upsertProject(input: UpsertProjectInput): string {
    const existing = this.db
      .query<{ id: string }, [string]>("SELECT id FROM projects WHERE common_dir = ?")
      .get(input.commonDir);

    if (existing !== null) {
      this.db
        .prepare(
          `UPDATE projects SET
            root_id = COALESCE(?, root_id),
            path = ?,
            name = ?,
            platform = ?,
            host = ?,
            remote_path = ?,
            default_branch = ?,
            current_branch = ?,
            is_shallow = ?,
            is_partial = ?,
            is_submodule = ?,
            inspection_json = ?,
            missing = 0,
            scanned_at = ?
          WHERE id = ?`,
        )
        .run(
          input.rootId,
          input.path,
          input.name,
          input.platform,
          input.host,
          input.remotePath,
          input.defaultBranch,
          input.currentBranch,
          input.isShallow ? 1 : 0,
          input.isPartial ? 1 : 0,
          input.isSubmodule ? 1 : 0,
          JSON.stringify(input.inspection),
          input.scannedAt,
          existing.id,
        );

      return existing.id;
    }

    const id = Bun.randomUUIDv7();

    this.db
      .prepare(
        `INSERT INTO projects (
          id, root_id, path, common_dir, name, platform, host, remote_path,
          default_branch, current_branch, is_shallow, is_partial, is_submodule,
          inspection_json, hidden, missing, scanned_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        id,
        input.rootId,
        input.path,
        input.commonDir,
        input.name,
        input.platform,
        input.host,
        input.remotePath,
        input.defaultBranch,
        input.currentBranch,
        input.isShallow ? 1 : 0,
        input.isPartial ? 1 : 0,
        input.isSubmodule ? 1 : 0,
        JSON.stringify(input.inspection),
        input.isSubmodule ? 1 : 0,
        input.scannedAt,
      );

    return id;
  }

  public markMissingForRoot(rootId: string, presentIds: ReadonlySet<string>): void {
    const rows = this.db.query<{ id: string }, [string]>("SELECT id FROM projects WHERE root_id = ?").all(rootId);
    const update = this.db.prepare("UPDATE projects SET missing = 1 WHERE id = ?");

    for (const row of rows) {
      if (!presentIds.has(row.id)) update.run(row.id);
    }
  }

  public listProjects(includeHidden: boolean, defaults: StudioDefaultsPresence): ProjectSummary[] {
    const sql = `
      SELECT p.*,
        COALESCE(mrc.open_mr_count, 0) AS open_mr_count,
        CASE WHEN mrl.project_id IS NOT NULL THEN 1 ELSE 0 END AS has_fetched_mrs,
        ps.config_mode AS ps_config_mode,
        ps.review_md_mode AS ps_review_md_mode,
        ps.skills_mode AS ps_skills_mode,
        ps.mcp_mode AS ps_mcp_mode
      FROM projects p
      LEFT JOIN project_settings ps ON ps.project_id = p.id
      LEFT JOIN merge_request_lists mrl ON mrl.project_id = p.id
      LEFT JOIN (
        SELECT project_id, COUNT(*) AS open_mr_count
        FROM merge_requests
        WHERE state = 'open'
        GROUP BY project_id
      ) mrc ON mrc.project_id = p.id
      ${includeHidden ? "" : "WHERE p.hidden = 0"}
      ORDER BY p.missing ASC, LOWER(p.name) ASC
    `;

    const rows = this.db.query<ProjectRow, []>(sql).all();

    return rows.map((row) => this.toProjectSummary(row, defaults));
  }

  public getProject(id: string, defaults: StudioDefaultsPresence): ProjectDetail | null {
    const row = this.db
      .query<ProjectRow, [string]>(
        `SELECT p.*,
          (SELECT COUNT(*) FROM merge_requests mr WHERE mr.project_id = p.id AND mr.state = 'open') AS open_mr_count,
          CASE WHEN mrl.project_id IS NOT NULL THEN 1 ELSE 0 END AS has_fetched_mrs,
          ps.config_mode AS ps_config_mode,
          ps.review_md_mode AS ps_review_md_mode,
          ps.skills_mode AS ps_skills_mode,
          ps.mcp_mode AS ps_mcp_mode
        FROM projects p
        LEFT JOIN project_settings ps ON ps.project_id = p.id
        LEFT JOIN merge_request_lists mrl ON mrl.project_id = p.id
        WHERE p.id = ?`,
      )
      .get(id);

    if (row === null) return null;

    const summary = this.toProjectSummary(row, defaults);
    const settings = this.getProjectSettings(id);
    const trustedEndpoints = this.listTrustedEndpoints(id);

    return {
      ...summary,
      settings,
      trustedEndpoints,
    };
  }

  public patchProject(
    id: string,
    patch: { readonly hidden?: boolean; readonly platformOverride?: KnownPlatform | null },
    defaults: StudioDefaultsPresence,
  ): ProjectDetail | null {
    const existing = this.getProject(id, defaults);

    if (existing === null) return null;

    const hidden = patch.hidden ?? existing.hidden;
    const platformOverride = patch.platformOverride !== undefined ? patch.platformOverride : existing.platformOverride;

    this.db
      .prepare("UPDATE projects SET hidden = ?, platform_override = ? WHERE id = ?")
      .run(hidden ? 1 : 0, platformOverride, id);

    return this.getProject(id, defaults);
  }

  public getProjectSettings(projectId: string): ProjectSettings {
    const row = this.db
      .query<ProjectSettingsRow, [string]>("SELECT * FROM project_settings WHERE project_id = ?")
      .get(projectId);

    if (row !== null) {
      return {
        projectId: row.project_id,
        configMode: row.config_mode,
        configOverrideYaml: row.config_override_yaml,
        reviewMdMode: row.review_md_mode,
        skillsMode: row.skills_mode,
        mcpMode: row.mcp_mode,
        updatedAt: row.updated_at,
      };
    }

    return {
      projectId,
      configMode: "fill",
      configOverrideYaml: null,
      reviewMdMode: "fallback",
      skillsMode: "fallback",
      mcpMode: "fallback",
      updatedAt: new Date(0).toISOString(),
    };
  }

  public saveProjectSettings(
    projectId: string,
    input: {
      readonly configMode: ConfigMode;
      readonly configOverrideYaml: string | null;
      readonly reviewMdMode: ReviewMdMode;
      readonly skillsMode: SkillsMode;
      readonly mcpMode: McpMode;
    },
  ): ProjectSettings {
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO project_settings (
          project_id, config_mode, config_override_yaml, review_md_mode, skills_mode, mcp_mode, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          config_mode = excluded.config_mode,
          config_override_yaml = excluded.config_override_yaml,
          review_md_mode = excluded.review_md_mode,
          skills_mode = excluded.skills_mode,
          mcp_mode = excluded.mcp_mode,
          updated_at = excluded.updated_at`,
      )
      .run(
        projectId,
        input.configMode,
        input.configOverrideYaml,
        input.reviewMdMode,
        input.skillsMode,
        input.mcpMode,
        now,
      );

    return this.getProjectSettings(projectId);
  }

  public listTrustedEndpoints(projectId: string): TrustedEndpoint[] {
    const rows = this.db
      .query<TrustedEndpointRow, [string]>(
        "SELECT * FROM trusted_endpoints WHERE project_id = ? ORDER BY created_at ASC",
      )
      .all(projectId);

    return rows.map((row) => ({
      projectId: row.project_id,
      variable: row.variable,
      url: row.url,
      createdAt: row.created_at,
    }));
  }

  public addTrustedEndpoint(projectId: string, variable: string, url: string): void {
    const now = new Date().toISOString();

    this.db
      .prepare("INSERT OR IGNORE INTO trusted_endpoints (project_id, variable, url, created_at) VALUES (?, ?, ?, ?)")
      .run(projectId, variable, url, now);
  }

  public removeTrustedEndpoint(projectId: string, variable: string, url: string): void {
    this.db
      .prepare("DELETE FROM trusted_endpoints WHERE project_id = ? AND variable = ? AND url = ?")
      .run(projectId, variable, url);
  }

  public deleteProject(id: string): boolean {
    const info = this.db.prepare("DELETE FROM projects WHERE id = ?").run(id);

    return info.changes > 0;
  }

  private toRoot(row: RootRow): RootRecord {
    let problems: string[] = [];

    try {
      const parsed = JSON.parse(row.last_scan_problems_json) as unknown;

      if (Array.isArray(parsed)) problems = parsed.filter((item): item is string => typeof item === "string");
    } catch {
      problems = [];
    }

    return {
      id: row.id,
      path: row.path,
      maxDepth: row.max_depth,
      nested: row.nested === 1,
      lastScanAt: row.last_scan_at,
      lastScanProblems: problems,
      createdAt: row.created_at,
    };
  }

  private toProjectSummary(row: ProjectRow, defaults: StudioDefaultsPresence): ProjectSummary {
    const inspection = this.parseInspection(row.inspection_json);
    const configMode: ConfigMode = row.ps_config_mode ?? "fill";
    const reviewMdMode: ReviewMdMode = row.ps_review_md_mode ?? "fallback";
    const skillsMode: SkillsMode = row.ps_skills_mode ?? "fallback";
    const mcpMode: McpMode = row.ps_mcp_mode ?? "fallback";

    const configLabel = this.resolveConfigLabel(inspection, configMode, defaults.hasConfig);
    const reviewMdLabel = this.resolveReviewMdLabel(inspection, reviewMdMode, defaults.hasReviewMd);
    const skillsLabel = this.resolveSkillsLabel(inspection, skillsMode, defaults.hasSkills);
    const mcpLabel = this.resolveMcpLabel(inspection, mcpMode, defaults.hasMcp);

    return {
      id: row.id,
      rootId: row.root_id,
      path: row.path,
      commonDir: row.common_dir,
      name: row.name,
      platform: row.platform,
      platformOverride: row.platform_override,
      effectivePlatform: row.platform_override ?? row.platform,
      host: row.host,
      remotePath: row.remote_path,
      defaultBranch: row.default_branch,
      currentBranch: row.current_branch,
      isShallow: row.is_shallow === 1,
      isPartial: row.is_partial === 1,
      isSubmodule: row.is_submodule === 1,
      inspection,
      openMrCount: row.has_fetched_mrs === 1 ? (row.open_mr_count ?? 0) : null,
      hidden: row.hidden === 1,
      missing: row.missing === 1,
      scannedAt: row.scanned_at,
      sourceLabels: {
        config: configLabel,
        reviewMd: reviewMdLabel,
        skills: skillsLabel,
        mcp: mcpLabel,
      },
    };
  }

  private resolveConfigLabel(
    inspection: ProjectInspection,
    mode: ConfigMode,
    hasStudio: boolean,
  ): "project" | "studio" | "merged" | "missing" {
    if (mode === "studio") return hasStudio ? "studio" : "missing";

    if (mode === "project") return inspection.config === "base" ? "project" : "missing";

    if (inspection.config === "base") return hasStudio ? "merged" : "project";

    return hasStudio ? "studio" : "missing";
  }

  private resolveReviewMdLabel(
    inspection: ProjectInspection,
    mode: ReviewMdMode,
    hasStudio: boolean,
  ): "project" | "studio" | "merged" | "agents" | "missing" {
    if (mode === "project") {
      if (inspection.reviewMd === "base") return "project";

      return inspection.agentsFiles.length > 0 ? "agents" : "missing";
    }

    if (mode === "studio") return hasStudio ? "studio" : "missing";

    if (mode === "append") {
      if (inspection.reviewMd === "base" && hasStudio) return "merged";

      if (inspection.reviewMd === "base") return "project";

      return hasStudio ? "studio" : "missing";
    }

    if (inspection.reviewMd === "base") return "project";

    if (hasStudio && inspection.agentsFiles.length > 0) return "merged";

    if (hasStudio) return "studio";

    return inspection.agentsFiles.length > 0 ? "agents" : "missing";
  }

  private resolveSkillsLabel(
    inspection: ProjectInspection,
    mode: SkillsMode,
    hasStudio: boolean,
  ): "project" | "studio" | "merged" | "missing" {
    const projectHas = inspection.skills === "base" && inspection.skillCount > 0;

    if (mode === "project") return projectHas ? "project" : "missing";

    if (mode === "merge") {
      if (projectHas && hasStudio) return "merged";

      if (projectHas) return "project";

      return hasStudio ? "studio" : "missing";
    }

    if (projectHas) return "project";

    return hasStudio ? "studio" : "missing";
  }

  private resolveMcpLabel(
    inspection: ProjectInspection,
    mode: McpMode,
    hasStudio: boolean,
  ): "project" | "studio" | "merged" | "missing" {
    const projectHas = inspection.mcp === "base" && inspection.mcpCount > 0;

    if (mode === "project") return projectHas ? "project" : "missing";

    if (mode === "merge") {
      if (projectHas && hasStudio) return "merged";

      if (projectHas) return "project";

      return hasStudio ? "studio" : "missing";
    }

    if (projectHas) return "project";

    return hasStudio ? "studio" : "missing";
  }

  private parseInspection(raw: string): ProjectInspection {
    try {
      const parsed = JSON.parse(raw) as Partial<ProjectInspection>;

      return {
        config: parsed.config ?? "missing",
        reviewMd: parsed.reviewMd ?? "missing",
        agentsFiles: Array.isArray(parsed.agentsFiles) ? parsed.agentsFiles : [],
        skills: parsed.skills ?? "missing",
        skillCount: typeof parsed.skillCount === "number" ? parsed.skillCount : 0,
        mcp: parsed.mcp ?? "missing",
        mcpCount: typeof parsed.mcpCount === "number" ? parsed.mcpCount : 0,
        configParseError: typeof parsed.configParseError === "string" ? parsed.configParseError : null,
        baseRef: typeof parsed.baseRef === "string" ? parsed.baseRef : null,
      };
    } catch {
      return {
        config: "missing",
        reviewMd: "missing",
        agentsFiles: [],
        skills: "missing",
        skillCount: 0,
        mcp: "missing",
        mcpCount: 0,
        configParseError: null,
        baseRef: null,
      };
    }
  }
}
