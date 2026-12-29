import type { ConfigMode, KnownPlatform, Origin, RoleAttribution, RunOverrideInput } from "../shared/types/api.ts";

export interface ComposedConfigResult {
  readonly ok: boolean;
  readonly config: Record<string, unknown> | null;
  readonly configKeys: Record<string, Origin>;
  readonly reviewer: RoleAttribution | null;
  readonly judge: RoleAttribution | null;
  readonly guide: RoleAttribution | null;
  readonly injected: boolean;
  readonly problems: readonly string[];
  readonly warnings: readonly string[];
}

export interface ConfigComposeInput {
  readonly mode: ConfigMode;
  readonly projectConfigYaml: string | null;
  readonly projectOverrideYaml: string | null;
  readonly studioConfigYaml: string | null;
  readonly studioEnabled: boolean;
  readonly runOverrides?: RunOverrideInput;
  readonly platform: KnownPlatform | null;
  readonly host: string | null;
}

export class ConfigComposer {
  public compose(input: ConfigComposeInput): ComposedConfigResult {
    const problems: string[] = [];
    const warnings: string[] = [];
    const projectObj = this.parseMapping(input.projectConfigYaml, "project .kerpeten.yml", problems);

    if (problems.length > 0) {
      return this.fail(problems, warnings);
    }

    const studioRaw = input.studioEnabled ? input.studioConfigYaml : null;
    const studioObj = this.parseMapping(studioRaw, "Studio default config", problems);

    if (problems.length > 0) {
      return this.fail(problems, warnings);
    }

    const overrideObj = this.parseMapping(input.projectOverrideYaml, "project config override", problems);

    if (problems.length > 0) {
      return this.fail(problems, warnings);
    }

    const merged: Record<string, unknown> = {};
    const origins: Record<string, Origin> = {};
    let injected = false;

    if (input.mode === "project") {
      if (projectObj === null) {
        return this.fail(["Project has no .kerpeten.yml on the target branch and mode is project-only"], warnings);
      }

      for (const [key, value] of Object.entries(projectObj)) {
        merged[key] = structuredClone(value);
        origins[key] = "project";
      }
    } else if (input.mode === "studio") {
      if (studioObj === null) {
        return this.fail(["Studio default config is empty or disabled while mode is studio-only"], warnings);
      }

      injected = true;

      for (const [key, value] of Object.entries(studioObj)) {
        if (key === "platform" || key === "backend") continue;

        merged[key] = structuredClone(value);
        origins[key] = "studio";
      }
    } else {
      if (projectObj !== null) {
        for (const [key, value] of Object.entries(projectObj)) {
          merged[key] = structuredClone(value);
          origins[key] = "project";
        }
      }

      if (studioObj !== null) {
        for (const [key, value] of Object.entries(studioObj)) {
          if (key === "platform" || key === "backend") continue;

          if (!(key in merged)) {
            merged[key] = structuredClone(value);
            origins[key] = "studio";
            injected = true;
          }
        }
      }
    }

    if (overrideObj !== null) {
      for (const [key, value] of Object.entries(overrideObj)) {
        if (key === "platform" || key === "backend") continue;

        merged[key] = structuredClone(value);
        origins[key] = "override";
        injected = true;
      }
    }

    if (input.runOverrides !== undefined) {
      const changed = this.applyRunOverrides(merged, origins, input.runOverrides);

      if (changed) injected = true;
    }

    if (
      input.platform !== null &&
      input.host !== null &&
      input.host !== "github.com" &&
      input.host !== "gitlab.com" &&
      !("platform" in merged)
    ) {
      merged.platform = input.platform;
      origins.platform = "computed";
      injected = true;
    }

    if (Object.keys(merged).length === 0) {
      return this.fail(["No Kerpeten configuration found in the project or Studio defaults"], warnings);
    }

    const models = this.asRecord(merged.models);
    const reviewerRaw = this.asRecord(models?.reviewer);
    const judgeRaw = this.asRecord(models?.judge);

    if (reviewerRaw === null || judgeRaw === null) {
      return this.fail(["Configuration must define models.reviewer and models.judge"], warnings);
    }

    const modelsOrigin: Origin = origins.models ?? "project";
    const reviewerOrigin: Origin = origins["models.reviewer"] ?? modelsOrigin;
    const judgeOrigin: Origin = origins["models.judge"] ?? modelsOrigin;

    const reviewer = this.toRoleAttribution(reviewerRaw, reviewerOrigin);
    const judge = this.toRoleAttribution(judgeRaw, judgeOrigin);

    if (reviewer === null || judge === null) {
      return this.fail(["models.reviewer and models.judge must each declare provider and model"], warnings);
    }

    const guideConfig = this.asRecord(merged.guide);
    const guideEnabled = guideConfig?.enabled === true;
    let guide: RoleAttribution | null = null;

    if (guideEnabled) {
      const guideRaw = this.asRecord(models?.guide);

      guide =
        guideRaw !== null
          ? this.toRoleAttribution(guideRaw, origins["models.guide"] ?? modelsOrigin)
          : { ...reviewer, profile: null };
    }

    return {
      ok: true,
      config: merged,
      configKeys: origins,
      reviewer,
      judge,
      guide,
      injected,
      problems,
      warnings,
    };
  }

  private applyRunOverrides(
    merged: Record<string, unknown>,
    origins: Record<string, Origin>,
    overrides: RunOverrideInput,
  ): boolean {
    const hasReviewerOverride =
      overrides.reviewerProvider !== undefined ||
      overrides.reviewerModel !== undefined ||
      overrides.reviewerEffort !== undefined ||
      overrides.reviewerProfile !== undefined;

    const hasJudgeOverride =
      overrides.judgeProvider !== undefined ||
      overrides.judgeModel !== undefined ||
      overrides.judgeEffort !== undefined;

    if (!hasReviewerOverride && !hasJudgeOverride) return false;

    const models = this.asRecord(merged.models) ?? {};

    merged.models = models;

    if (hasReviewerOverride) {
      const rev = { ...(this.asRecord(models.reviewer) ?? {}) };

      if (overrides.reviewerProvider !== undefined) rev.provider = overrides.reviewerProvider;

      if (overrides.reviewerModel !== undefined) rev.model = overrides.reviewerModel;

      if (overrides.reviewerEffort !== undefined) {
        if (overrides.reviewerEffort === null || overrides.reviewerEffort === "") delete rev.effort;
        else rev.effort = overrides.reviewerEffort;
      }

      if (overrides.reviewerProfile !== undefined) {
        if (overrides.reviewerProfile === null) delete rev.profile;
        else rev.profile = overrides.reviewerProfile;
      }

      if (rev.provider === "chatgpt") {
        delete rev.base_url;
        delete rev.api_key_env;
        delete rev.max_output_tokens;
      }

      models.reviewer = rev;
      origins["models.reviewer"] = "override";
    }

    if (hasJudgeOverride) {
      const jdg = { ...(this.asRecord(models.judge) ?? {}) };

      if (overrides.judgeProvider !== undefined) jdg.provider = overrides.judgeProvider;

      if (overrides.judgeModel !== undefined) jdg.model = overrides.judgeModel;

      if (overrides.judgeEffort !== undefined) {
        if (overrides.judgeEffort === null || overrides.judgeEffort === "") delete jdg.effort;
        else jdg.effort = overrides.judgeEffort;
      }

      if (jdg.provider === "chatgpt") {
        delete jdg.base_url;
        delete jdg.api_key_env;
        delete jdg.max_output_tokens;
      }

      models.judge = jdg;
      origins["models.judge"] = "override";
    }

    return true;
  }

  private parseMapping(
    yaml: string | null,
    label: string,
    problems: string[],
  ): Record<string, unknown> | null {
    if (yaml === null || yaml.trim() === "") return null;

    try {
      const parsed = Bun.YAML.parse(yaml) as unknown;

      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        problems.push(`${label}: expected a YAML mapping`);

        return null;
      }

      return JSON.parse(JSON.stringify(parsed)) as Record<string, unknown>;
    } catch (error) {
      problems.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);

      return null;
    }
  }

  private toRoleAttribution(raw: Record<string, unknown>, origin: Origin): RoleAttribution | null {
    const provider = typeof raw.provider === "string" ? raw.provider.trim() : "";
    const model = typeof raw.model === "string" ? raw.model.trim() : "";

    if (provider === "" || model === "") return null;

    return {
      provider,
      model,
      effort: typeof raw.effort === "string" && raw.effort !== "" ? raw.effort : null,
      profile: typeof raw.profile === "string" && raw.profile !== "" ? raw.profile : null,
      baseUrl: typeof raw.base_url === "string" && raw.base_url !== "" ? raw.base_url : null,
      origin,
    };
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private fail(problems: readonly string[], warnings: readonly string[]): ComposedConfigResult {
    return {
      ok: false,
      config: null,
      configKeys: {},
      reviewer: null,
      judge: null,
      guide: null,
      injected: false,
      problems,
      warnings,
    };
  }
}
