import type { DefaultSkill, Origin, SkillsMode } from "../shared/types/api.ts";

export interface InjectedSkillFile {
  readonly repoPath: string;
  readonly name: string;
  readonly content: string;
  readonly digest: string;
}

export interface ComposedSkillsResult {
  readonly ok: boolean;
  readonly injectedFiles: readonly InjectedSkillFile[];
  readonly skillFolderToAdd: string | null;
  readonly effectiveSkills: readonly { readonly name: string; readonly origin: Origin; readonly digest: string }[];
  readonly problems: readonly string[];
}

const SKILL_NAME_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export class SkillComposer {
  public static readonly STUDIO_SKILLS_FOLDER = ".kerpeten-studio/skills";

  public static readonly MAX_SKILL_PATHS = 10;

  public static readonly MAX_SKILLS = 50;

  public static validateSkillInput(input: {
    readonly name: string;
    readonly description: string;
    readonly body: string;
  }): string[] {
    const problems: string[] = [];

    if (!SKILL_NAME_PATTERN.test(input.name) || input.name === "." || input.name === "..") {
      problems.push("Skill name must be 1 to 64 letters, digits, ., _, or -");
    }

    if (input.description.trim() === "") {
      problems.push("Skill description must not be empty");
    }

    if (input.description.includes("\n") || input.description.includes("\r")) {
      problems.push("Skill description must be a single line");
    }

    if (input.body.trim() === "") {
      problems.push("Skill instructions must not be empty");
    }

    return problems;
  }

  public static formatManifest(skill: Pick<DefaultSkill, "name" | "description" | "body">): string {
    const safeDescription = JSON.stringify(skill.description.trim());

    return `---\nname: ${skill.name}\ndescription: ${safeDescription}\n---\n\n${skill.body.trim()}\n`;
  }

  public static digest(content: string): string {
    return new Bun.CryptoHasher("sha256").update(content).digest("hex");
  }

  public compose(input: {
    readonly mode: SkillsMode;
    readonly existingPaths: readonly string[];
    readonly projectExplicitEmptyPaths: boolean;
    readonly projectSkills: readonly { readonly name: string; readonly digest: string }[];
    readonly studioSkills: readonly DefaultSkill[];
  }): ComposedSkillsResult {
    const enabledStudio = input.studioSkills.filter((skill) => skill.enabled);
    const projectEntries = input.projectSkills.map((skill) => ({
      name: skill.name,
      origin: "project" as const,
      digest: skill.digest,
    }));

    if (input.mode === "project" || enabledStudio.length === 0) {
      return {
        ok: true,
        injectedFiles: [],
        skillFolderToAdd: null,
        effectiveSkills: projectEntries,
        problems: [],
      };
    }

    if (input.mode === "fallback" && (projectEntries.length > 0 || input.projectExplicitEmptyPaths)) {
      return {
        ok: true,
        injectedFiles: [],
        skillFolderToAdd: null,
        effectiveSkills: projectEntries,
        problems: [],
      };
    }

    if (
      !input.existingPaths.includes(SkillComposer.STUDIO_SKILLS_FOLDER) &&
      input.existingPaths.length >= SkillComposer.MAX_SKILL_PATHS
    ) {
      return {
        ok: false,
        injectedFiles: [],
        skillFolderToAdd: null,
        effectiveSkills: projectEntries,
        problems: [
          `Project already configures ${input.existingPaths.length} skills.paths entries; Kerpeten allows at most ${SkillComposer.MAX_SKILL_PATHS}`,
        ],
      };
    }

    const projectNames = new Set(projectEntries.map((item) => item.name));
    const injectedFiles: InjectedSkillFile[] = [];
    const effective: { name: string; origin: "project" | "studio"; digest: string }[] = [...projectEntries];

    for (const skill of enabledStudio) {
      if (projectNames.has(skill.name)) continue;

      const content = SkillComposer.formatManifest(skill);
      const digest = SkillComposer.digest(content);

      injectedFiles.push({
        repoPath: `${SkillComposer.STUDIO_SKILLS_FOLDER}/${skill.name}/SKILL.md`,
        name: skill.name,
        content,
        digest,
      });

      effective.push({
        name: skill.name,
        origin: "studio",
        digest,
      });
    }

    if (effective.length > SkillComposer.MAX_SKILLS) {
      return {
        ok: false,
        injectedFiles: [],
        skillFolderToAdd: null,
        effectiveSkills: effective,
        problems: [`Total skills (${effective.length}) exceed Kerpeten's limit of ${SkillComposer.MAX_SKILLS}`],
      };
    }

    return {
      ok: true,
      injectedFiles,
      skillFolderToAdd: injectedFiles.length > 0 ? SkillComposer.STUDIO_SKILLS_FOLDER : null,
      effectiveSkills: effective,
      problems: [],
    };
  }
}
