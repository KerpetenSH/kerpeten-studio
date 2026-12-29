import type { Database } from "bun:sqlite";
import type { DefaultMcpServer, DefaultSkill, DefaultsBundle } from "../shared/types/api.ts";
import type { StudioDefaultsPresence } from "./ProjectRepository.ts";

interface DocumentRow {
  readonly kind: "config_yaml" | "review_md";
  readonly content: string;
  readonly enabled: number;
  readonly updated_at: string;
}

interface SkillRow {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly enabled: number;
  readonly updated_at: string;
}

interface McpRow {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly token_env: string | null;
  readonly tools_json: string | null;
  readonly position: number;
  readonly enabled: number;
  readonly updated_at: string;
}

const STARTER_CONFIG_YAML = `models:
  reviewer:
    provider: chatgpt
    model: gpt-6.3-astra
  judge:
    provider: chatgpt
    model: gpt-6-luna
    effort: max
thresholds:
  inline: 60
  summary: 30
limits:
  max_inline_comments: 10
  max_summary_comments: 10
  max_judge_parallel: 3
comment_language: en
`;

export class DefaultsRepository {
  private readonly db: Database;

  public constructor(db: Database) {
    this.db = db;
  }

  public getBundle(): DefaultsBundle {
    const configRow = this.db
      .query<DocumentRow, []>("SELECT * FROM default_documents WHERE kind = 'config_yaml'")
      .get();

    const reviewMdRow = this.db
      .query<DocumentRow, []>("SELECT * FROM default_documents WHERE kind = 'review_md'")
      .get();

    return {
      config: {
        yaml: configRow?.content ?? STARTER_CONFIG_YAML,
        enabled: configRow ? configRow.enabled === 1 : true,
        updatedAt: configRow?.updated_at ?? null,
      },
      reviewMd: {
        content: reviewMdRow?.content ?? "",
        enabled: reviewMdRow ? reviewMdRow.enabled === 1 : true,
        updatedAt: reviewMdRow?.updated_at ?? null,
      },
      skills: this.listSkills(),
      mcpServers: this.listMcpServers(),
    };
  }

  public getPresence(): StudioDefaultsPresence {
    const bundle = this.getBundle();

    return {
      hasConfig: bundle.config.enabled && bundle.config.yaml.trim().length > 0,
      hasReviewMd: bundle.reviewMd.enabled && bundle.reviewMd.content.trim().length > 0,
      hasSkills: bundle.skills.some((skill) => skill.enabled),
      hasMcp: bundle.mcpServers.some((server) => server.enabled),
    };
  }

  public saveConfig(yaml: string, enabled: boolean): DefaultsBundle["config"] {
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO default_documents (kind, content, enabled, updated_at)
         VALUES ('config_yaml', ?, ?, ?)
         ON CONFLICT(kind) DO UPDATE SET content = excluded.content, enabled = excluded.enabled, updated_at = excluded.updated_at`,
      )
      .run(yaml, enabled ? 1 : 0, now);

    return { yaml, enabled, updatedAt: now };
  }

  public saveReviewMd(content: string, enabled: boolean): DefaultsBundle["reviewMd"] {
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO default_documents (kind, content, enabled, updated_at)
         VALUES ('review_md', ?, ?, ?)
         ON CONFLICT(kind) DO UPDATE SET content = excluded.content, enabled = excluded.enabled, updated_at = excluded.updated_at`,
      )
      .run(content, enabled ? 1 : 0, now);

    return { content, enabled, updatedAt: now };
  }

  public listSkills(): DefaultSkill[] {
    const rows = this.db.query<SkillRow, []>("SELECT * FROM default_skills ORDER BY LOWER(name) ASC").all();

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      body: row.body,
      enabled: row.enabled === 1,
      updatedAt: row.updated_at,
    }));
  }

  public getSkill(id: string): DefaultSkill | null {
    const row = this.db.query<SkillRow, [string]>("SELECT * FROM default_skills WHERE id = ?").get(id);

    if (row === null) return null;

    return {
      id: row.id,
      name: row.name,
      description: row.description,
      body: row.body,
      enabled: row.enabled === 1,
      updatedAt: row.updated_at,
    };
  }

  public createSkill(input: {
    readonly name: string;
    readonly description: string;
    readonly body: string;
    readonly enabled: boolean;
  }): DefaultSkill {
    const id = Bun.randomUUIDv7();
    const now = new Date().toISOString();

    this.db
      .prepare(
        "INSERT INTO default_skills (id, name, description, body, enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(id, input.name, input.description, input.body, input.enabled ? 1 : 0, now);

    return this.getSkill(id)!;
  }

  public updateSkill(
    id: string,
    input: {
      readonly name: string;
      readonly description: string;
      readonly body: string;
      readonly enabled: boolean;
    },
  ): DefaultSkill | null {
    const now = new Date().toISOString();
    const info = this.db
      .prepare("UPDATE default_skills SET name = ?, description = ?, body = ?, enabled = ?, updated_at = ? WHERE id = ?")
      .run(input.name, input.description, input.body, input.enabled ? 1 : 0, now, id);

    return info.changes > 0 ? this.getSkill(id) : null;
  }

  public deleteSkill(id: string): boolean {
    return this.db.prepare("DELETE FROM default_skills WHERE id = ?").run(id).changes > 0;
  }

  public listMcpServers(): DefaultMcpServer[] {
    const rows = this.db.query<McpRow, []>("SELECT * FROM default_mcp_servers ORDER BY position ASC, LOWER(name) ASC").all();

    return rows.map((row) => this.toMcp(row));
  }

  public getMcpServer(id: string): DefaultMcpServer | null {
    const row = this.db.query<McpRow, [string]>("SELECT * FROM default_mcp_servers WHERE id = ?").get(id);

    return row === null ? null : this.toMcp(row);
  }

  public createMcpServer(input: {
    readonly name: string;
    readonly url: string;
    readonly tokenEnv: string | null;
    readonly tools: readonly string[] | null;
    readonly enabled: boolean;
  }): DefaultMcpServer {
    const id = Bun.randomUUIDv7();
    const now = new Date().toISOString();
    const maxRow = this.db
      .query<{ max_pos: number | null }, []>("SELECT MAX(position) AS max_pos FROM default_mcp_servers")
      .get();
    const position = (maxRow?.max_pos ?? -1) + 1;

    this.db
      .prepare(
        `INSERT INTO default_mcp_servers (id, name, url, token_env, tools_json, position, enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.url,
        input.tokenEnv,
        input.tools === null ? null : JSON.stringify(input.tools),
        position,
        input.enabled ? 1 : 0,
        now,
      );

    return this.getMcpServer(id)!;
  }

  public updateMcpServer(
    id: string,
    input: {
      readonly name: string;
      readonly url: string;
      readonly tokenEnv: string | null;
      readonly tools: readonly string[] | null;
      readonly enabled: boolean;
    },
  ): DefaultMcpServer | null {
    const now = new Date().toISOString();
    const info = this.db
      .prepare(
        `UPDATE default_mcp_servers
         SET name = ?, url = ?, token_env = ?, tools_json = ?, enabled = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.name,
        input.url,
        input.tokenEnv,
        input.tools === null ? null : JSON.stringify(input.tools),
        input.enabled ? 1 : 0,
        now,
        id,
      );

    return info.changes > 0 ? this.getMcpServer(id) : null;
  }

  public deleteMcpServer(id: string): boolean {
    return this.db.prepare("DELETE FROM default_mcp_servers WHERE id = ?").run(id).changes > 0;
  }

  private toMcp(row: McpRow): DefaultMcpServer {
    let tools: string[] | null = null;

    if (row.tools_json !== null) {
      try {
        const parsed = JSON.parse(row.tools_json) as unknown;

        if (Array.isArray(parsed)) tools = parsed.filter((item): item is string => typeof item === "string");
      } catch {
        tools = null;
      }
    }

    return {
      id: row.id,
      name: row.name,
      url: row.url,
      tokenEnv: row.token_env,
      tools,
      position: row.position,
      enabled: row.enabled === 1,
      updatedAt: row.updated_at,
    };
  }
}
