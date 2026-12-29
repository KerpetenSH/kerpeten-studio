import type { DefaultMcpServer, DefaultSkill } from "../../shared/types/api.ts";
import { h, renderMarkdown } from "../core/dom.ts";
import type { AppState, DefaultsTab } from "../core/store.ts";
import type { UiController } from "./types.ts";

let configYamlDraft: string | null = null;
let configEnabledDraft = true;
let configValidation: { valid: boolean; schemaProblems: string[]; setupProblems: string[] } | null = null;
const quickConfig = {
  reviewerProvider: "chatgpt",
  reviewerModel: "gpt-6.3-astra",
  reviewerEffort: "",
  reviewerProfile: "normal",
  judgeProvider: "chatgpt",
  judgeModel: "gpt-6-luna",
  judgeEffort: "max",
  inlineThreshold: "60",
  summaryThreshold: "30",
  language: "en",
};

let reviewMdDraft: string | null = null;
let reviewMdEnabledDraft = true;

let selectedSkillId: string | null = null;
let skillForm = { name: "", description: "", body: "", enabled: true };

let selectedMcpId: string | null = null;
let mcpForm = { name: "", url: "", tokenEnv: "", toolsText: "", enabled: true };

let newSecretName = "";
let newSecretValue = "";

export function resetDefaultsDrafts(): void {
  configYamlDraft = null;
  reviewMdDraft = null;
  configValidation = null;
}

export function renderDefaultsView(state: AppState, ctrl: UiController): HTMLElement {
  const defaults = state.defaults;
  const page = h("div", { className: "page settings" });

  page.appendChild(
    h(
      "div",
      { className: "hero" },
      h(
        "div",
        null,
        h("div", { className: "overline slashes" }, "Global Fallback Layer"),
        h("h1", null, "Studio defaults"),
      ),
    ),
  );

  page.appendChild(
    h(
      "div",
      { className: "notice" },
      "Project-level definitions always win. Studio defaults apply automatically whenever a project does not specify its own .kerpeten.yml, REVIEW.md, skills, or MCP servers.",
    ),
  );

  const tabBtn = (tab: DefaultsTab, label: string, count?: number) =>
    h(
      "button",
      {
        type: "button",
        attrs: { "aria-pressed": state.defaultsTab === tab ? "true" : "false" },
        on: { click: () => ctrl.navigate("defaults", { defaultsTab: tab }) },
      },
      label,
      count !== undefined ? h("code", null, String(count)) : null,
    );

  page.appendChild(
    h(
      "div",
      { className: "tabs" },
      tabBtn("config", "Config (.kerpeten.yml)"),
      tabBtn("review-md", "REVIEW.md"),
      tabBtn("skills", "Skills", defaults?.skills.length ?? 0),
      tabBtn("mcp", "MCP servers", defaults?.mcpServers.length ?? 0),
      tabBtn("secrets", "Secrets & CLI"),
    ),
  );

  if (defaults === null) {
    page.appendChild(h("div", { className: "surface pad muted" }, "Loading defaults..."));

    return page;
  }

  if (configYamlDraft === null) {
    configYamlDraft = defaults.config.yaml;
    configEnabledDraft = defaults.config.enabled;
  }

  if (reviewMdDraft === null) {
    reviewMdDraft = defaults.reviewMd.content;
    reviewMdEnabledDraft = defaults.reviewMd.enabled;
  }

  if (state.defaultsTab === "config") {
    page.appendChild(renderConfigTab(ctrl));
  } else if (state.defaultsTab === "review-md") {
    page.appendChild(renderReviewMdTab(ctrl));
  } else if (state.defaultsTab === "skills") {
    page.appendChild(renderSkillsTab(defaults.skills, ctrl));
  } else if (state.defaultsTab === "mcp") {
    page.appendChild(renderMcpTab(defaults.mcpServers, ctrl));
  } else {
    page.appendChild(renderSecretsTab(state, ctrl));
  }

  return page;
}

function renderConfigTab(ctrl: UiController): HTMLElement {
  const yamlText = configYamlDraft ?? "";
  const quick = quickConfig;

  const applyQuick = (): void => {
    const revLines = [
      `    provider: ${quick.reviewerProvider}`,
      `    model: ${quick.reviewerModel}`,
      ...(quick.reviewerEffort ? [`    effort: ${quick.reviewerEffort}`] : []),
      ...(quick.reviewerProfile === "heavy" ? [`    profile: heavy`] : []),
    ];
    const judgeLines = [
      `    provider: ${quick.judgeProvider}`,
      `    model: ${quick.judgeModel}`,
      ...(quick.judgeEffort ? [`    effort: ${quick.judgeEffort}`] : []),
    ];

    configYamlDraft = [
      "models:",
      "  reviewer:",
      ...revLines,
      "  judge:",
      ...judgeLines,
      "thresholds:",
      `  inline: ${Number.parseInt(quick.inlineThreshold, 10) || 60}`,
      `  summary: ${Number.parseInt(quick.summaryThreshold, 10) || 30}`,
      `comment_language: ${quick.language || "en"}`,
      "",
    ].join("\n");
    ctrl.store.update({});
  };

  return h(
    "div",
    { className: "two" },
    h(
      "section",
      { className: "surface pad stack" },
      h("h3", null, "Quick builder"),
      h(
        "label",
        { className: "check" },
        h("input", {
          type: "checkbox",
          checked: configEnabledDraft,
          on: {
            change: (event) => {
              configEnabledDraft = (event.target as HTMLInputElement).checked;
            },
          },
        }),
        "Enable Studio default config fallback",
      ),
      h(
        "div",
        { className: "fields" },
        h(
          "label",
          { className: "field" },
          "Reviewer provider",
          h(
            "select",
            {
              on: {
                change: (event) => {
                  quick.reviewerProvider = (event.target as HTMLSelectElement).value;
                },
              },
            },
            ["chatgpt", "openrouter", "openai", "anthropic"].map((p) =>
              h("option", { value: p, selected: quick.reviewerProvider === p }, p),
            ),
          ),
        ),
        h(
          "label",
          { className: "field" },
          "Reviewer model",
          h("input", {
            value: quick.reviewerModel,
            on: {
              input: (event) => {
                quick.reviewerModel = (event.target as HTMLInputElement).value;
              },
            },
          }),
        ),
        h(
          "label",
          { className: "field" },
          "Reviewer effort",
          h(
            "select",
            {
              on: {
                change: (event) => {
                  quick.reviewerEffort = (event.target as HTMLSelectElement).value;
                },
              },
            },
            ["", "low", "medium", "high", "xhigh", "max"].map((e) =>
              h("option", { value: e, selected: quick.reviewerEffort === e }, e || "provider default"),
            ),
          ),
        ),
        h(
          "label",
          { className: "field" },
          "Reviewer profile",
          h(
            "select",
            {
              on: {
                change: (event) => {
                  quick.reviewerProfile = (event.target as HTMLSelectElement).value;
                },
              },
            },
            h("option", { value: "normal", selected: quick.reviewerProfile === "normal" }, "normal"),
            h("option", { value: "heavy", selected: quick.reviewerProfile === "heavy" }, "heavy"),
          ),
        ),
      ),
      h(
        "div",
        { className: "fields" },
        h(
          "label",
          { className: "field" },
          "Judge provider",
          h(
            "select",
            {
              on: {
                change: (event) => {
                  quick.judgeProvider = (event.target as HTMLSelectElement).value;
                },
              },
            },
            ["chatgpt", "openrouter", "openai", "anthropic"].map((p) =>
              h("option", { value: p, selected: quick.judgeProvider === p }, p),
            ),
          ),
        ),
        h(
          "label",
          { className: "field" },
          "Judge model",
          h("input", {
            value: quick.judgeModel,
            on: {
              input: (event) => {
                quick.judgeModel = (event.target as HTMLInputElement).value;
              },
            },
          }),
        ),
        h(
          "label",
          { className: "field" },
          "Judge effort",
          h(
            "select",
            {
              on: {
                change: (event) => {
                  quick.judgeEffort = (event.target as HTMLSelectElement).value;
                },
              },
            },
            ["", "low", "medium", "high", "xhigh", "max"].map((e) =>
              h("option", { value: e, selected: quick.judgeEffort === e }, e || "provider default"),
            ),
          ),
        ),
        h(
          "label",
          { className: "field" },
          "Comment language",
          h("input", {
            value: quick.language,
            on: {
              input: (event) => {
                quick.language = (event.target as HTMLInputElement).value;
              },
            },
          }),
        ),
      ),
      h("button", { type: "button", on: { click: applyQuick } }, "Generate YAML from form →"),
    ),
    h(
      "section",
      { className: "surface pad stack" },
      h(
        "div",
        { className: "split" },
        h("h3", null, "Raw .kerpeten.yml"),
        h(
          "div",
          { className: "row tight" },
          h(
            "button",
            {
              className: "compact",
              type: "button",
              on: {
                click: async () => {
                  configValidation = await ctrl.api.validateDefaultConfig(configYamlDraft ?? "");
                  ctrl.store.update({});
                },
              },
            },
            "Validate",
          ),
          h(
            "button",
            {
              className: "primary compact",
              type: "button",
              on: {
                click: async () => {
                  try {
                    const saved = await ctrl.api.saveDefaultConfig(configYamlDraft ?? "", configEnabledDraft);

                    configValidation = { valid: true, schemaProblems: [], setupProblems: saved.setupProblems };
                    await ctrl.refreshDefaults();
                    await ctrl.refreshProjects();
                    ctrl.store.notify("Default config saved");
                  } catch (error) {
                    ctrl.store.notify(error instanceof Error ? error.message : String(error));
                  }
                },
              },
            },
            "Save config",
          ),
        ),
      ),
      h("textarea", {
        className: "editor tall",
        value: yamlText,
        on: {
          input: (event) => {
            configYamlDraft = (event.target as HTMLTextAreaElement).value;
          },
        },
      }),
      configValidation
        ? h(
            "div",
            {
              className: `notice ${!configValidation.valid ? "bad-box" : configValidation.setupProblems.length > 0 ? "warn-box" : ""}`,
            },
            !configValidation.valid
              ? `Schema errors: ${configValidation.schemaProblems.join(" · ")}`
              : configValidation.setupProblems.length > 0
                ? `Schema valid · Setup notices: ${configValidation.setupProblems.join(" · ")}`
                : "Valid Kerpeten configuration ✓",
          )
        : null,
    ),
  );
}

function renderReviewMdTab(ctrl: UiController): HTMLElement {
  const content = reviewMdDraft ?? "";

  return h(
    "div",
    { className: "stack" },
    h(
      "div",
      { className: "split wrap" },
      h(
        "label",
        { className: "check" },
        h("input", {
          type: "checkbox",
          checked: reviewMdEnabledDraft,
          on: {
            change: (event) => {
              reviewMdEnabledDraft = (event.target as HTMLInputElement).checked;
            },
          },
        }),
        "Apply Studio REVIEW.md when a project has none (preserves project AGENTS.md / CLAUDE.md)",
      ),
      h(
        "div",
        { className: "row tight" },
        h("span", { className: "mono subtle" }, `${content.length} / 40,000 chars`),
        h(
          "button",
          {
            className: "primary compact",
            type: "button",
            on: {
              click: async () => {
                try {
                  await ctrl.api.saveDefaultReviewMd(reviewMdDraft ?? "", reviewMdEnabledDraft);
                  await ctrl.refreshDefaults();
                  await ctrl.refreshProjects();
                  ctrl.store.notify("Default REVIEW.md saved");
                } catch (error) {
                  ctrl.store.notify(error instanceof Error ? error.message : String(error));
                }
              },
            },
          },
          "Save REVIEW.md",
        ),
      ),
    ),
    h(
      "div",
      { className: "two" },
      h(
        "section",
        { className: "surface pad stack" },
        h("h3", null, "Markdown source"),
        h("textarea", {
          className: "editor tall",
          placeholder: "# Review rules\n\n- Flag missing auth checks on state-changing routes...",
          value: content,
          on: {
            input: (event) => {
              reviewMdDraft = (event.target as HTMLTextAreaElement).value;
              const previewEl = document.getElementById("review-md-preview");

              if (previewEl) previewEl.replaceChildren(renderMarkdown(reviewMdDraft));
            },
          },
        }),
      ),
      h(
        "section",
        { className: "surface pad stack" },
        h("h3", null, "Preview"),
        h("div", { id: "review-md-preview", className: "render" }, renderMarkdown(content)),
      ),
    ),
  );
}

function renderSkillsTab(skills: readonly DefaultSkill[], ctrl: UiController): HTMLElement {
  const selectSkill = (skill: DefaultSkill | null): void => {
    selectedSkillId = skill?.id ?? null;
    skillForm = skill
      ? { name: skill.name, description: skill.description, body: skill.body, enabled: skill.enabled }
      : { name: "", description: "", body: "", enabled: true };
    ctrl.store.update({});
  };

  return h(
    "div",
    { className: "library" },
    h(
      "section",
      { className: "surface pad stack tight" },
      h(
        "div",
        { className: "split" },
        h("h3", null, "Skills"),
        h("button", { className: "compact primary", type: "button", on: { click: () => selectSkill(null) } }, "+ New"),
      ),
      skills.length === 0
        ? h("p", { className: "muted" }, "No Studio skills yet.")
        : skills.map((skill) =>
            h(
              "button",
              {
                className: "nav",
                type: "button",
                attrs: { "aria-current": selectedSkillId === skill.id ? "page" : null },
                on: { click: () => selectSkill(skill) },
              },
              h("span", { className: `dot ${skill.enabled ? "ok" : "subtle"}` }),
              h("span", { className: "truncate" }, skill.name),
            ),
          ),
    ),
    h(
      "section",
      { className: "surface pad stack" },
      h("h3", null, selectedSkillId ? `Edit skill: ${skillForm.name}` : "Create Studio skill (SKILL.md)"),
      h(
        "div",
        { className: "fields" },
        h(
          "label",
          { className: "field" },
          "Skill name (folder slug)",
          h("input", {
            value: skillForm.name,
            placeholder: "sql-safety",
            on: {
              input: (event) => {
                skillForm.name = (event.target as HTMLInputElement).value;
              },
            },
          }),
        ),
        h(
          "label",
          { className: "field" },
          "Description (single line)",
          h("input", {
            value: skillForm.description,
            placeholder: "Check SQL queries for parameterization and N+1 loops",
            on: {
              input: (event) => {
                skillForm.description = (event.target as HTMLInputElement).value;
              },
            },
          }),
        ),
      ),
      h(
        "label",
        { className: "check" },
        h("input", {
          type: "checkbox",
          checked: skillForm.enabled,
          on: {
            change: (event) => {
              skillForm.enabled = (event.target as HTMLInputElement).checked;
            },
          },
        }),
        "Enabled in Studio fallback",
      ),
      h(
        "label",
        { className: "field" },
        "Instructions (SKILL.md body)",
        h("textarea", {
          className: "editor",
          rows: 12,
          value: skillForm.body,
          placeholder: "Describe what the reviewer should inspect when this skill applies...",
          on: {
            input: (event) => {
              skillForm.body = (event.target as HTMLTextAreaElement).value;
            },
          },
        }),
      ),
      h(
        "div",
        { className: "row split" },
        selectedSkillId
          ? h(
              "button",
              {
                className: "danger compact",
                type: "button",
                on: {
                  click: async () => {
                    await ctrl.api.deleteSkill(selectedSkillId!);
                    selectedSkillId = null;
                    skillForm = { name: "", description: "", body: "", enabled: true };
                    await ctrl.refreshDefaults();
                    await ctrl.refreshProjects();
                    ctrl.store.notify("Skill deleted");
                  },
                },
              },
              "Delete",
            )
          : h("span"),
        h(
          "button",
          {
            className: "primary",
            type: "button",
            on: {
              click: async () => {
                try {
                  const saved = selectedSkillId
                    ? await ctrl.api.updateSkill(selectedSkillId, skillForm)
                    : await ctrl.api.createSkill(skillForm);

                  selectedSkillId = saved.id;
                  await ctrl.refreshDefaults();
                  await ctrl.refreshProjects();
                  ctrl.store.notify("Skill saved");
                } catch (error) {
                  ctrl.store.notify(error instanceof Error ? error.message : String(error));
                }
              },
            },
          },
          "Save skill",
        ),
      ),
    ),
  );
}

function renderMcpTab(servers: readonly DefaultMcpServer[], ctrl: UiController): HTMLElement {
  const selectServer = (server: DefaultMcpServer | null): void => {
    selectedMcpId = server?.id ?? null;
    mcpForm = server
      ? {
          name: server.name,
          url: server.url,
          tokenEnv: server.tokenEnv ?? "",
          toolsText: server.tools?.join(", ") ?? "",
          enabled: server.enabled,
        }
      : { name: "", url: "", tokenEnv: "", toolsText: "", enabled: false };
    ctrl.store.update({});
  };

  return h(
    "div",
    { className: "library" },
    h(
      "section",
      { className: "surface pad stack tight" },
      h(
        "div",
        { className: "split" },
        h("h3", null, "MCP servers"),
        h("button", { className: "compact primary", type: "button", on: { click: () => selectServer(null) } }, "+ New"),
      ),
      servers.length === 0
        ? h("p", { className: "muted" }, "No Studio MCP servers configured.")
        : servers.map((server) =>
            h(
              "button",
              {
                className: "nav",
                type: "button",
                attrs: { "aria-current": selectedMcpId === server.id ? "page" : null },
                on: { click: () => selectServer(server) },
              },
              h("span", { className: `dot ${server.enabled ? "ok" : "subtle"}` }),
              h("span", { className: "truncate" }, server.name),
            ),
          ),
    ),
    h(
      "section",
      { className: "surface pad stack" },
      h("h3", null, selectedMcpId ? `Edit MCP server: ${mcpForm.name}` : "Add Studio MCP server"),
      h(
        "div",
        { className: "fields" },
        h(
          "label",
          { className: "field" },
          "Server name (lowercase slug)",
          h("input", {
            value: mcpForm.name,
            placeholder: "docs-mcp",
            on: {
              input: (event) => {
                mcpForm.name = (event.target as HTMLInputElement).value;
              },
            },
          }),
        ),
        h(
          "label",
          { className: "field" },
          "HTTP(S) Endpoint URL",
          h("input", {
            value: mcpForm.url,
            placeholder: "https://mcp.example.com/mcp",
            on: {
              input: (event) => {
                mcpForm.url = (event.target as HTMLInputElement).value;
              },
            },
          }),
        ),
        h(
          "label",
          { className: "field" },
          "Token env var (optional, must end in _TOKEN)",
          h("input", {
            value: mcpForm.tokenEnv,
            placeholder: "DOCS_MCP_TOKEN",
            on: {
              input: (event) => {
                mcpForm.tokenEnv = (event.target as HTMLInputElement).value;
              },
            },
          }),
        ),
        h(
          "label",
          { className: "field" },
          "Allowed tools (comma-separated, optional)",
          h("input", {
            value: mcpForm.toolsText,
            placeholder: "search_docs, get_spec",
            on: {
              input: (event) => {
                mcpForm.toolsText = (event.target as HTMLInputElement).value;
              },
            },
          }),
        ),
      ),
      h(
        "label",
        { className: "check" },
        h("input", {
          type: "checkbox",
          checked: mcpForm.enabled,
          on: {
            change: (event) => {
              mcpForm.enabled = (event.target as HTMLInputElement).checked;
            },
          },
        }),
        "Enabled & trusted as Studio default MCP server",
      ),
      h(
        "div",
        { className: "row split" },
        selectedMcpId
          ? h(
              "button",
              {
                className: "danger compact",
                type: "button",
                on: {
                  click: async () => {
                    await ctrl.api.deleteMcpServer(selectedMcpId!);
                    selectedMcpId = null;
                    mcpForm = { name: "", url: "", tokenEnv: "", toolsText: "", enabled: false };
                    await ctrl.refreshDefaults();
                    await ctrl.refreshProjects();
                    ctrl.store.notify("MCP server deleted");
                  },
                },
              },
              "Delete",
            )
          : h("span"),
        h(
          "button",
          {
            className: "primary",
            type: "button",
            on: {
              click: async () => {
                const toolsList = mcpForm.toolsText
                  .split(",")
                  .map((t) => t.trim())
                  .filter(Boolean);

                const payload = {
                  name: mcpForm.name,
                  url: mcpForm.url,
                  tokenEnv: mcpForm.tokenEnv.trim() || null,
                  tools: toolsList.length > 0 ? toolsList : null,
                  enabled: mcpForm.enabled,
                };

                try {
                  const saved = selectedMcpId
                    ? await ctrl.api.updateMcpServer(selectedMcpId, payload)
                    : await ctrl.api.createMcpServer(payload);

                  selectedMcpId = saved.id;
                  await ctrl.refreshDefaults();
                  await ctrl.refreshProjects();
                  ctrl.store.notify("MCP server saved");
                } catch (error) {
                  ctrl.store.notify(error instanceof Error ? error.message : String(error));
                }
              },
            },
          },
          "Save MCP server",
        ),
      ),
    ),
  );
}

function renderSecretsTab(state: AppState, ctrl: UiController): HTMLElement {
  let kerpetenBinDraft = state.settings?.kerpetenBin ?? "";

  return h(
    "div",
    { className: "two" },
    h(
      "section",
      { className: "surface pad stack" },
      h("h3", null, "API Keys & MCP Tokens"),
      h("p", { className: "muted" }, "Stored locally in secrets.json (mode 0600). Environment variables take priority. Values are never sent back to the UI."),
      h(
        "div",
        { className: "stack tight" },
        state.secrets.map((sec) =>
          h(
            "div",
            { className: "split" },
            h("code", null, sec.name),
            h(
              "div",
              { className: "row tight" },
              h("span", { className: `tag ${sec.set ? "ok" : ""}` }, sec.set ? `set (${sec.source})` : "unset"),
              sec.source === "file"
                ? h(
                    "button",
                    {
                      className: "quiet compact",
                      type: "button",
                      on: {
                        click: async () => {
                          await ctrl.api.deleteSecret(sec.name);
                          await ctrl.refreshDefaults();
                          ctrl.store.notify(`Removed ${sec.name}`);
                        },
                      },
                    },
                    "Clear",
                  )
                : null,
            ),
          ),
        ),
      ),
      h(
        "div",
        { className: "fields divider" },
        h(
          "label",
          { className: "field" },
          "Variable name",
          h("input", {
            value: newSecretName,
            placeholder: "OPENROUTER_API_KEY",
            on: {
              input: (event) => {
                newSecretName = (event.target as HTMLInputElement).value.toUpperCase();
              },
            },
          }),
        ),
        h(
          "label",
          { className: "field" },
          "Secret value",
          h("input", {
            type: "password",
            value: newSecretValue,
            placeholder: "sk-...",
            on: {
              input: (event) => {
                newSecretValue = (event.target as HTMLInputElement).value;
              },
            },
          }),
        ),
      ),
      h(
        "button",
        {
          className: "primary compact",
          type: "button",
          on: {
            click: async () => {
              if (!newSecretName.trim() || !newSecretValue) return;

              try {
                await ctrl.api.setSecret(newSecretName.trim(), newSecretValue);
                newSecretName = "";
                newSecretValue = "";
                await ctrl.refreshDefaults();
                ctrl.store.notify("Secret saved locally");
              } catch (error) {
                ctrl.store.notify(error instanceof Error ? error.message : String(error));
              }
            },
          },
        },
        "Store secret",
      ),
    ),
    h(
      "section",
      { className: "surface pad stack" },
      h("h3", null, "Kerpeten CLI & Diagnostics"),
      h(
        "label",
        { className: "field" },
        "Custom Kerpeten executable or script path (optional)",
        h("input", {
          className: "mono",
          value: kerpetenBinDraft,
          placeholder: "Auto-detect (>= 0.17.0)",
          on: {
            input: (event) => {
              kerpetenBinDraft = (event.target as HTMLInputElement).value;
            },
          },
        }),
      ),
      h(
        "button",
        {
          className: "compact",
          type: "button",
          on: {
            click: async () => {
              const updated = await ctrl.api.patchSettings({ kerpetenBin: kerpetenBinDraft.trim() || null });

              ctrl.store.update({ settings: updated });
              await ctrl.refreshSystem();
              ctrl.store.notify("CLI setting updated");
            },
          },
        },
        "Save CLI path",
      ),
      state.system
        ? h(
            "div",
            { className: "stack tight divider" },
            h("span", { className: "overline" }, "Detected tools"),
            state.system.tools.map((tool) =>
              h(
                "div",
                { className: "split mono" },
                h("span", null, `${tool.name} ${tool.version ?? ""}`),
                h("span", { className: `tag ${tool.ok ? "ok" : "warn"}` }, tool.ok ? "ready" : tool.detail ?? "missing"),
              ),
            ),
          )
        : null,
    ),
  );
}
