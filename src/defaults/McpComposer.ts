import type { DefaultMcpServer, McpMode, Origin, TrustedEndpoint } from "../shared/types/api.ts";

const MCP_NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

const TOKEN_ENV_PATTERN = /^[A-Z][A-Z0-9_]*_TOKEN$/;

const RESERVED_ENV = /^(CI_|GITHUB_|GITLAB_|GLAB_|GH_|KERPETEN_|ACTIONS_|RUNNER_)/;

const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export interface KerpetenMcpEntry {
  readonly name: string;
  readonly url: string;
  readonly token_env?: string;
  readonly tools?: readonly string[];
}

export interface ComposedMcpResult {
  readonly ok: boolean;
  readonly servers: readonly KerpetenMcpEntry[];
  readonly origins: readonly { readonly name: string; readonly url: string; readonly origin: Origin }[];
  readonly changed: boolean;
  readonly problems: readonly string[];
}

export interface EndpointRequirement {
  readonly variable: string;
  readonly url: string;
  readonly source: "project" | "studio" | "override";
}

export class McpComposer {
  public static readonly MAX_SERVERS = 5;

  public static validateServerInput(input: {
    readonly name: string;
    readonly url: string;
    readonly tokenEnv: string | null;
    readonly tools: readonly string[] | null;
  }): string[] {
    const problems: string[] = [];

    if (!MCP_NAME_PATTERN.test(input.name) || input.name === "repo") {
      problems.push("MCP server name must be lowercase letters, digits or hyphens (1-32 chars, not 'repo')");
    }

    let parsedUrl: URL | null = null;

    try {
      parsedUrl = new URL(input.url);
    } catch {
      problems.push("MCP server URL must be a valid http or https URL");
    }

    if (parsedUrl !== null) {
      if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
        problems.push("MCP server URL must use https (or http for localhost)");
      } else if (parsedUrl.protocol === "http:" && !LOOPBACK_HOSTS.has(parsedUrl.hostname)) {
        problems.push("Plain http MCP URLs are only allowed for localhost, 127.0.0.1 or [::1]");
      }

      if (parsedUrl.username !== "" || parsedUrl.password !== "") {
        problems.push("MCP server URL must not contain embedded credentials");
      }

      if (input.url.includes("?") || input.url.includes("#") || input.url.includes(",")) {
        problems.push("MCP server URL must not contain ?, #, or commas");
      }
    }

    if (input.tokenEnv !== null && input.tokenEnv !== "") {
      if (!TOKEN_ENV_PATTERN.test(input.tokenEnv) || RESERVED_ENV.test(input.tokenEnv)) {
        problems.push("token_env must be an uppercase *_TOKEN variable and not a reserved CI/platform/Kerpeten name");
      }
    }

    if (input.tools !== null) {
      if (input.tools.length > 16) problems.push("At most 16 tools may be listed per MCP server");

      const seen = new Set<string>();

      for (const tool of input.tools) {
        if (!TOOL_NAME_PATTERN.test(tool)) problems.push(`Invalid MCP tool name: ${tool}`);

        if (seen.has(tool)) problems.push(`Duplicate MCP tool name: ${tool}`);

        seen.add(tool);
      }
    }

    return problems;
  }

  public compose(input: {
    readonly mode: McpMode;
    readonly projectMcpPresent: boolean;
    readonly projectServers: readonly KerpetenMcpEntry[];
    readonly studioServers: readonly DefaultMcpServer[];
  }): ComposedMcpResult {
    const enabledStudio = input.studioServers.filter((server) => server.enabled);
    const projectOrigins = input.projectServers.map((server) => ({
      name: server.name,
      url: server.url,
      origin: "project" as const,
    }));

    if (input.mode === "project" || enabledStudio.length === 0) {
      return {
        ok: true,
        servers: input.projectServers,
        origins: projectOrigins,
        changed: false,
        problems: [],
      };
    }

    if (input.mode === "fallback" && input.projectMcpPresent) {
      return {
        ok: true,
        servers: input.projectServers,
        origins: projectOrigins,
        changed: false,
        problems: [],
      };
    }

    const combined: KerpetenMcpEntry[] = [...input.projectServers];
    const origins: { readonly name: string; readonly url: string; readonly origin: Origin }[] = [...projectOrigins];
    const seen = new Set(combined.map((entry) => entry.name));
    let changed = false;

    for (const server of enabledStudio) {
      if (seen.has(server.name)) continue;

      seen.add(server.name);
      const entry: KerpetenMcpEntry = {
        name: server.name,
        url: server.url,
        ...(server.tokenEnv ? { token_env: server.tokenEnv } : {}),
        ...(server.tools !== null && server.tools.length > 0 ? { tools: server.tools } : {}),
      };

      combined.push(entry);
      origins.push({ name: server.name, url: server.url, origin: "studio" });
      changed = true;
    }

    if (combined.length > McpComposer.MAX_SERVERS) {
      return {
        ok: false,
        servers: combined,
        origins,
        changed,
        problems: [`Combined MCP server count (${combined.length}) exceeds Kerpeten's limit of ${McpComposer.MAX_SERVERS}`],
      };
    }

    return {
      ok: true,
      servers: combined,
      origins,
      changed,
      problems: [],
    };
  }

  public static evaluateTrust(input: {
    readonly config: Record<string, unknown>;
    readonly configKeys: Readonly<Record<string, Origin>>;
    readonly mcpOrigins: readonly { readonly name: string; readonly url: string; readonly origin: Origin }[];
    readonly projectTrusted: readonly TrustedEndpoint[];
    readonly inheritedTrustedEnv: string | undefined;
  }): {
    readonly trustedEnvValue: string | undefined;
    readonly untrusted: readonly EndpointRequirement[];
  } {
    const trustedPairs = new Set<string>();

    if (input.inheritedTrustedEnv) {
      for (const part of input.inheritedTrustedEnv.split(/[\s,]+/)) {
        const trimmed = part.trim();

        if (trimmed.includes("=")) trustedPairs.add(trimmed);
      }
    }

    for (const approved of input.projectTrusted) {
      trustedPairs.add(`${approved.variable}=${approved.url}`);
    }

    const originByMcpName = new Map(input.mcpOrigins.map((entry) => [entry.name, entry.origin]));
    const untrusted: EndpointRequirement[] = [];

    const mcpList = Array.isArray(input.config.mcp) ? (input.config.mcp as Record<string, unknown>[]) : [];

    for (const server of mcpList) {
      const name = typeof server.name === "string" ? server.name : "";
      const url = typeof server.url === "string" ? server.url : "";
      const tokenEnv = typeof server.token_env === "string" ? server.token_env : "";

      if (url === "" || tokenEnv === "") continue;

      const origin = originByMcpName.get(name) ?? "project";
      const pair = `${tokenEnv}=${url}`;

      if (origin === "studio" || origin === "override") {
        trustedPairs.add(pair);
      } else if (!trustedPairs.has(pair)) {
        untrusted.push({ variable: tokenEnv, url, source: "project" });
      }
    }

    const models =
      typeof input.config.models === "object" && input.config.models !== null
        ? (input.config.models as Record<string, unknown>)
        : {};

    for (const role of ["reviewer", "judge", "guide"] as const) {
      const entry = models[role];

      if (typeof entry !== "object" || entry === null) continue;

      const rec = entry as Record<string, unknown>;
      const baseUrl = typeof rec.base_url === "string" ? rec.base_url : "";
      const apiKeyEnv = typeof rec.api_key_env === "string" ? rec.api_key_env : "";

      if (baseUrl === "" || apiKeyEnv === "") continue;

      const roleOrigin = input.configKeys[`models.${role}`] ?? input.configKeys.models ?? "project";
      const pair = `${apiKeyEnv}=${baseUrl}`;

      if (roleOrigin === "studio" || roleOrigin === "override") {
        trustedPairs.add(pair);
      } else if (!trustedPairs.has(pair)) {
        untrusted.push({ variable: apiKeyEnv, url: baseUrl, source: "project" });
      }
    }

    return {
      trustedEnvValue: trustedPairs.size > 0 ? [...trustedPairs].join(",") : undefined,
      untrusted,
    };
  }
}
