import type { ProjectInspector } from "../projects/ProjectInspector.ts";
import type {
  DefaultsBundle,
  EffectiveSetup,
  KnownPlatform,
  ProjectDetail,
  RunAttribution,
  RunOverrideInput,
} from "../shared/types/api.ts";
import { ConfigComposer } from "./ConfigComposer.ts";
import { type EndpointRequirement, type KerpetenMcpEntry, McpComposer } from "./McpComposer.ts";
import { ReviewMdComposer } from "./ReviewMdComposer.ts";
import { type InjectedSkillFile, SkillComposer } from "./SkillComposer.ts";

export interface ResolvedExecutionPlan {
  readonly ok: boolean;
  readonly effectiveSetup: EffectiveSetup;
  readonly attribution: RunAttribution | null;
  readonly effectiveConfig: Record<string, unknown> | null;
  readonly configInjected: boolean;
  readonly injectReviewMd: string | null;
  readonly reviewMdStudioApplied: boolean;
  readonly injectedSkills: readonly InjectedSkillFile[];
  readonly trustedEndpointsEnv: string | undefined;
  readonly untrustedEndpoints: readonly EndpointRequirement[];
  readonly problems: readonly string[];
  readonly warnings: readonly string[];
}

export class EffectiveSetupResolver {
  private readonly inspector: ProjectInspector;

  private readonly configComposer = new ConfigComposer();

  private readonly reviewMdComposer = new ReviewMdComposer();

  private readonly skillComposer = new SkillComposer();

  private readonly mcpComposer = new McpComposer();

  public constructor(inspector: ProjectInspector) {
    this.inspector = inspector;
  }

  public async resolveForCommit(input: {
    readonly project: ProjectDetail;
    readonly repoPath: string;
    readonly baseRev: string | null;
    readonly defaults: DefaultsBundle;
    readonly kerpetenVersion: string;
    readonly runOverrides?: RunOverrideInput;
  }): Promise<ResolvedExecutionPlan> {
    const { project, repoPath, baseRev, defaults } = input;
    const problems: string[] = [];
    const warnings: string[] = [];

    const projectConfigYaml = baseRev === null ? null : await this.inspector.readGitFile(repoPath, baseRev, ".kerpeten.yml");
    const projectReviewMd = baseRev === null ? null : await this.inspector.readGitFile(repoPath, baseRev, "REVIEW.md");
    const projectAgents: { readonly name: string; readonly content: string }[] = [];

    if (baseRev !== null) {
      for (const name of ["AGENTS.md", "CLAUDE.md"]) {
        const text = await this.inspector.readGitFile(repoPath, baseRev, name);

        if (text !== null) projectAgents.push({ name, content: text });
      }
    }

    const knownPlatform: KnownPlatform | null =
      project.effectivePlatform === "unknown" ? null : project.effectivePlatform;

    const configComposed = this.configComposer.compose({
      mode: project.settings.configMode,
      projectConfigYaml,
      projectOverrideYaml: project.settings.configOverrideYaml,
      studioConfigYaml: defaults.config.yaml,
      studioEnabled: defaults.config.enabled,
      runOverrides: input.runOverrides,
      platform: knownPlatform,
      host: project.host,
    });

    problems.push(...configComposed.problems);
    warnings.push(...configComposed.warnings);

    if (!configComposed.ok || configComposed.config === null || configComposed.reviewer === null || configComposed.judge === null) {
      return this.failed(project.id, baseRev, problems, warnings);
    }

    const effectiveConfig = structuredClone(configComposed.config);
    const configKeys = { ...configComposed.configKeys };
    let configInjected = configComposed.injected;

    const projectRawObj = this.safeParseObject(projectConfigYaml);
    const projectMcpPresent = projectRawObj !== null && "mcp" in projectRawObj;
    const projectMcpList = Array.isArray(effectiveConfig.mcp)
      ? (effectiveConfig.mcp as KerpetenMcpEntry[])
      : [];

    const mcpComposed = this.mcpComposer.compose({
      mode: project.settings.mcpMode,
      projectMcpPresent,
      projectServers: projectMcpPresent ? (projectRawObj.mcp as KerpetenMcpEntry[]) : projectMcpList,
      studioServers: defaults.mcpServers,
    });

    problems.push(...mcpComposed.problems);

    if (mcpComposed.ok && mcpComposed.changed) {
      effectiveConfig.mcp = mcpComposed.servers;
      configKeys.mcp = projectMcpPresent ? "override" : "studio";
      configInjected = true;
    }

    const projectSkillsSection =
      projectRawObj !== null && typeof projectRawObj.skills === "object" && projectRawObj.skills !== null
        ? (projectRawObj.skills as { paths?: unknown })
        : null;

    const projectExplicitEmptyPaths =
      projectSkillsSection !== null && Array.isArray(projectSkillsSection.paths) && projectSkillsSection.paths.length === 0;

    const existingSkillPaths = this.extractSkillPaths(effectiveConfig);
    const projectSkills: { readonly name: string; readonly digest: string }[] = [];

    if (baseRev !== null) {
      for (const folder of existingSkillPaths) {
        const treePaths = await this.inspector.listGitTreePaths(repoPath, baseRev, folder);

        for (const treePath of treePaths) {
          if (!treePath.endsWith("/SKILL.md")) continue;

          const rel = treePath.slice(folder.length + 1);
          const name = rel.split("/")[0] ?? "";

          if (name === "") continue;

          const content = await this.inspector.readGitFile(repoPath, baseRev, treePath);

          if (content === null) continue;

          projectSkills.push({ name, digest: SkillComposer.digest(content) });
        }
      }
    }

    const skillsComposed = this.skillComposer.compose({
      mode: project.settings.skillsMode,
      existingPaths: existingSkillPaths,
      projectExplicitEmptyPaths,
      projectSkills,
      studioSkills: defaults.skills,
    });

    problems.push(...skillsComposed.problems);

    if (skillsComposed.ok && skillsComposed.skillFolderToAdd !== null) {
      const nextPaths = existingSkillPaths.includes(skillsComposed.skillFolderToAdd)
        ? existingSkillPaths
        : [...existingSkillPaths, skillsComposed.skillFolderToAdd];

      effectiveConfig.skills = { paths: nextPaths };
      configKeys.skills = projectSkills.length > 0 ? "override" : "studio";
      configInjected = true;
    }

    const reviewMdComposed = this.reviewMdComposer.compose({
      mode: project.settings.reviewMdMode,
      projectReviewMd,
      projectAgentsFiles: projectAgents,
      studioReviewMd: defaults.reviewMd.content,
      studioEnabled: defaults.reviewMd.enabled,
    });

    problems.push(...reviewMdComposed.problems);

    const trust = McpComposer.evaluateTrust({
      config: effectiveConfig,
      configKeys,
      mcpOrigins: mcpComposed.origins,
      projectTrusted: project.trustedEndpoints,
      inheritedTrustedEnv: process.env.KERPETEN_TRUSTED_ENDPOINTS,
    });

    const attribution: RunAttribution = {
      kerpetenVersion: input.kerpetenVersion,
      reviewer: configComposed.reviewer,
      judge: configComposed.judge,
      guide: configComposed.guide,
      configKeys,
      configHash: null,
      reviewMd: {
        origin: reviewMdComposed.origin,
        digest: reviewMdComposed.digest,
      },
      skills: skillsComposed.effectiveSkills,
      mcp: mcpComposed.origins,
    };

    const effectiveConfigYaml = JSON.stringify(effectiveConfig, null, 2);

    return {
      ok: problems.length === 0,
      effectiveSetup: {
        projectId: project.id,
        targetRef: baseRev,
        attribution,
        effectiveConfigYaml,
        effectiveReviewMd: reviewMdComposed.effectiveContent,
        untrustedEndpoints: trust.untrusted,
        problems,
        warnings,
      },
      attribution,
      effectiveConfig,
      configInjected,
      injectReviewMd: reviewMdComposed.injectContent,
      reviewMdStudioApplied: reviewMdComposed.studioApplied,
      injectedSkills: skillsComposed.injectedFiles,
      trustedEndpointsEnv: trust.trustedEnvValue,
      untrustedEndpoints: trust.untrusted,
      problems,
      warnings,
    };
  }

  private extractSkillPaths(config: Record<string, unknown>): string[] {
    const skills = config.skills;

    if (typeof skills === "object" && skills !== null && "paths" in skills) {
      const paths = (skills as { paths?: unknown }).paths;

      if (Array.isArray(paths)) {
        return paths.filter((entry): entry is string => typeof entry === "string");
      }
    }

    return [".kerpeten/skills"];
  }

  private safeParseObject(yaml: string | null): Record<string, unknown> | null {
    if (yaml === null || yaml.trim() === "") return null;

    try {
      const parsed = Bun.YAML.parse(yaml) as unknown;

      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  private failed(
    projectId: string,
    targetRef: string | null,
    problems: readonly string[],
    warnings: readonly string[],
  ): ResolvedExecutionPlan {
    return {
      ok: false,
      effectiveSetup: {
        projectId,
        targetRef,
        attribution: null,
        effectiveConfigYaml: null,
        effectiveReviewMd: null,
        untrustedEndpoints: [],
        problems,
        warnings,
      },
      attribution: null,
      effectiveConfig: null,
      configInjected: false,
      injectReviewMd: null,
      reviewMdStudioApplied: false,
      injectedSkills: [],
      trustedEndpointsEnv: undefined,
      untrustedEndpoints: [],
      problems,
      warnings,
    };
  }
}
