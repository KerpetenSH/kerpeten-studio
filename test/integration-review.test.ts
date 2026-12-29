import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StudioApp } from "../src/app/StudioApp.ts";
import { CommandRunner } from "../src/process/CommandRunner.ts";

const cleanupDirs: string[] = [];
let mockModelServer: ReturnType<typeof Bun.serve> | null = null;
let app: StudioApp | null = null;
const originalPath = process.env.PATH ?? "";
const originalTrusted = process.env.KERPETEN_TRUSTED_ENDPOINTS;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));

  cleanupDirs.push(dir);

  return dir;
}

afterAll(async () => {
  process.env.PATH = originalPath;

  if (originalTrusted === undefined) delete process.env.KERPETEN_TRUSTED_ENDPOINTS;
  else process.env.KERPETEN_TRUSTED_ENDPOINTS = originalTrusted;

  if (app !== null) await app.shutdown();

  if (mockModelServer !== null) mockModelServer.stop(true);

  for (const dir of cleanupDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("End-to-end dry-run review with ShadowBase and real Kerpeten 0.17.0", () => {
  test("injects Studio defaults without touching user repo, runs dry-run review, and posts comments", async () => {
    const workspace = makeTempDir("studio-e2e-ws-");
    const dataDir = makeTempDir("studio-e2e-data-");
    const binDir = makeTempDir("studio-e2e-bin-");
    const repoDir = join(workspace, "app-repo");
    const ghLogPath = join(binDir, "gh-calls.jsonl");

    mkdirSync(repoDir, { recursive: true });
    const runner = new CommandRunner();

    await runner.run(["git", "init", "-b", "main"], { cwd: repoDir });
    await runner.run(["git", "config", "user.email", "dev@example.com"], { cwd: repoDir });
    await runner.run(["git", "config", "user.name", "Dev"], { cwd: repoDir });
    await runner.run(["git", "remote", "add", "origin", "git@github.com:acme/app-repo.git"], { cwd: repoDir });

    writeFileSync(join(repoDir, "AGENTS.md"), "Always validate user input before dividing.\n");
    writeFileSync(join(repoDir, "calc.ts"), "export function add(a: number, b: number): number {\n  return a + b;\n}\n");
    await runner.run(["git", "add", "."], { cwd: repoDir });
    await runner.run(["git", "commit", "-m", "base commit"], { cwd: repoDir });

    const baseSha = (await runner.run(["git", "rev-parse", "HEAD"], { cwd: repoDir })).stdout.trim();

    await runner.run(["git", "checkout", "-b", "feat/divide"], { cwd: repoDir });
    writeFileSync(
      join(repoDir, "calc.ts"),
      [
        "export function add(a: number, b: number): number {",
        "  return a + b;",
        "}",
        "",
        "export function divide(a: number, b: number): number {",
        "  return a / b;",
        "}",
        "",
      ].join("\n"),
    );
    await runner.run(["git", "add", "calc.ts"], { cwd: repoDir });
    await runner.run(["git", "commit", "-m", "add divide"], { cwd: repoDir });

    const headSha = (await runner.run(["git", "rev-parse", "HEAD"], { cwd: repoDir })).stdout.trim();

    await runner.run(["git", "update-ref", "refs/remotes/origin/main", baseSha], { cwd: repoDir });
    await runner.run(["git", "update-ref", "refs/remotes/origin/feat/divide", headSha], { cwd: repoDir });
    await runner.run(["git", "update-ref", "refs/pull/42/head", headSha], { cwd: repoDir });
    await runner.run(["git", "checkout", "main"], { cwd: repoDir });

    const headBefore = readFileSync(join(repoDir, ".git", "HEAD"), "utf8");

    const modelCalls: { model: string; bodyText: string }[] = [];

    mockModelServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const payload = (await req.json()) as {
          model?: string;
          messages?: readonly { readonly role?: string }[];
          response_format?: unknown;
        };
        const model = payload.model ?? "unknown";
        const bodyText = JSON.stringify(payload);
        const messages = payload.messages ?? [];
        const hasToolResult = messages.some((m) => m.role === "tool");

        modelCalls.push({ model, bodyText });

        const isJudge = model.includes("judge");
        const isAudit = bodyText.includes("publication_audit") || bodyText.includes('"hold"');

        if (!isAudit && !hasToolResult) {
          const noteArgs = isJudge
            ? {
                key: "verdict",
                value: {
                  evidence: [{ location: "calc.ts:6", note: "divide returns a / b directly" }],
                  rationale: "Division by zero is unchecked when b is 0.",
                  impact: "broken",
                  trigger: "normal",
                  fix_effort: "easy",
                  verdict: "verified",
                  origin: "introduced",
                },
              }
            : {
                key: "div-zero",
                value: {
                  file: "calc.ts",
                  start_line: 5,
                  end_line: 7,
                  category: "bug",
                  title: "Unchecked division by zero",
                  body: "Passing b = 0 returns Infinity or NaN instead of failing.",
                  fix: "Check if (b === 0) throw new RangeError('Division by zero');",
                  evidence: [{ location: "calc.ts:6", note: "returns a / b without checking b === 0 per REVIEW.md" }],
                },
              };

          return new Response(
            JSON.stringify({
              id: `chatcmpl-${modelCalls.length}`,
              object: "chat.completion",
              created: Math.floor(Date.now() / 1000),
              model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      {
                        id: `call_note_${modelCalls.length}`,
                        type: "function",
                        function: {
                          name: "write_note",
                          arguments: JSON.stringify(noteArgs),
                        },
                      },
                    ],
                  },
                  finish_reason: "tool_calls",
                },
              ],
              usage: { prompt_tokens: 150, completion_tokens: 60, total_tokens: 210 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }

        const content = isAudit ? JSON.stringify({ hold: [] }) : "Done";

        return new Response(
          JSON.stringify({
            id: `chatcmpl-${modelCalls.length}`,
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [
              {
                index: 0,
                message: { role: "assistant", content },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 150, completion_tokens: 60, total_tokens: 210 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });

    const mockModelUrl = `http://127.0.0.1:${mockModelServer.port}/v1`;
    const prObj = {
      number: 42,
      title: "Add divide helper",
      body: "Adds divide(a, b)",
      state: "open",
      draft: false,
      merged: false,
      html_url: "https://github.com/acme/app-repo/pull/42",
      updated_at: "2026-01-01T00:00:00Z",
      user: { login: "dev" },
      head: {
        ref: "feat/divide",
        sha: headSha,
        repo: {
          id: 1001,
          full_name: "acme/app-repo",
          html_url: "https://github.com/acme/app-repo",
          clone_url: "https://github.com/acme/app-repo.git",
        },
      },
      base: {
        ref: "main",
        sha: baseSha,
        repo: {
          id: 1001,
          full_name: "acme/app-repo",
          html_url: "https://github.com/acme/app-repo",
          clone_url: "https://github.com/acme/app-repo.git",
        },
      },
    };

    const detailObj = { ...prObj, additions: 4, deletions: 0, changed_files: 1 };
    const hostileName = "<img src=x onerror=alert(1)>.ts";
    const changedFiles = [
      {
        filename: "calc.ts",
        status: "modified",
        additions: 4,
        deletions: 0,
        changes: 4,
        patch: "@@ -1,3 +1,7 @@\n export function add(a: number, b: number): number {\n   return a + b;\n }\n+\n+export function divide(a: number, b: number): number {\n+  return a / b;\n+}",
      },
      { filename: hostileName, status: "added", additions: 1, deletions: 0, changes: 1, patch: "@@ -0,0 +1 @@\n+x" },
    ];
    const statsAnswer = {
      data: {
        repository: {
          pullRequest: {
            headRefOid: headSha,
            commits: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ commit: { oid: headSha, message: "Add divide", committedDate: "2026-12-01", author: { name: "Dev" },
                url: "https://github.com/acme/app-repo/commit/" + headSha,
                parents: { nodes: [{ oid: baseSha }], pageInfo: { hasNextPage: false } } } }],
            },
          },
          pullRequests: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [{ number: 42, headRefOid: headSha, additions: 4, deletions: 0, changedFiles: 1 }],
          },
        },
      },
    };

    const fakeGhScript = [
      "#!/usr/bin/env bun",
      'import { appendFileSync, readFileSync } from "node:fs";',
      `const logPath = ${JSON.stringify(ghLogPath)};`,
      `const pr = ${JSON.stringify(prObj)};`,
      `const detail = ${JSON.stringify(detailObj)};`,
      `const files = ${JSON.stringify(changedFiles)};`,
      `const stats = ${JSON.stringify(statsAnswer)};`,
      "const args = process.argv.slice(2);",
      "let stdinText = '';",
      "if (!process.stdin.isTTY) { try { stdinText = readFileSync(0, 'utf8'); } catch {} }",
      "appendFileSync(logPath, JSON.stringify({ args, stdinText }) + '\\n');",
      "if (args[0] === '--version') { console.log('gh version 2.99.0'); process.exit(0); }",
      "if (args[0] === 'auth' && args[1] === 'status') { console.log('Logged in to github.com account dev'); process.exit(0); }",
      "const apiIdx = args.indexOf('api');",
      "if (apiIdx >= 0) {",
      "  const endpoint = args.find((a) => a.startsWith('repos/') || a.startsWith('/repos/')) ?? '';",
      "  const methodIdx = args.indexOf('--method');",
      "  const method = methodIdx >= 0 ? args[methodIdx + 1] : 'GET';",
      "  if (args.includes('graphql')) { console.log(JSON.stringify(stats)); process.exit(0); }",
      "  if (method === 'POST') {",
      "    console.log(JSON.stringify({ id: 9001, html_url: 'https://github.com/acme/app-repo/pull/42#comment-9001' }));",
      "    process.exit(0);",
      "  }",
      "  if (endpoint.includes('/pulls?')) { console.log(JSON.stringify([pr])); process.exit(0); }",
      "  if (endpoint.endsWith('/pulls/42')) { console.log(JSON.stringify(detail)); process.exit(0); }",
      "  if (endpoint.includes('/pulls/42/files')) { console.log(JSON.stringify(files)); process.exit(0); }",
      "  if (endpoint.includes('/comments') || endpoint.includes('/reviews') || endpoint.includes('/issues/')) {",
      "    console.log('[]');",
      "    process.exit(0);",
      "  }",
      "  console.log('[]');",
      "  process.exit(0);",
      "}",
      "console.log('{}');",
    ].join("\n");

    const fakeGhPath = join(binDir, "gh");

    writeFileSync(fakeGhPath, fakeGhScript);
    chmodSync(fakeGhPath, 0o755);

    process.env.PATH = `${binDir}:${originalPath}`;

    app = new StudioApp({ port: 0, dataDir });
    const started = await app.start({ mode: "headless", port: 0, dataDir, entryArgv: [] });
    const origin = app.server.origin;
    const nonce = new URL(started.url).searchParams.get("token") ?? "";

    const exchangeRes = await fetch(`${origin}/api/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nonce }),
    });
    const { token } = (await exchangeRes.json()) as { token: string };
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    await fetch(`${origin}/api/secrets/MOCK_OPENAI_API_KEY`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ value: "sk-mock-local-test-key" }),
    });

    const defaultConfigYaml = [
      "models:",
      "  reviewer:",
      "    provider: openai",
      "    model: mock-reviewer-v1",
      `    base_url: ${mockModelUrl}`,
      "    api_key_env: MOCK_OPENAI_API_KEY",
      "  judge:",
      "    provider: openai",
      "    model: mock-judge-v1",
      "    effort: high",
      `    base_url: ${mockModelUrl}`,
      "    api_key_env: MOCK_OPENAI_API_KEY",
      "thresholds:",
      "  inline: 60",
      "  summary: 30",
    ].join("\n");

    const saveCfgRes = await fetch(`${origin}/api/defaults/config`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ yaml: defaultConfigYaml, enabled: true }),
    });

    expect(saveCfgRes.status).toBe(200);

    await fetch(`${origin}/api/defaults/review-md`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ content: "Always catch division by zero bugs.", enabled: true }),
    });

    await fetch(`${origin}/api/defaults/skills`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "math-safety",
        description: "Check arithmetic edge cases",
        body: "Inspect division operations for zero denominators.",
        enabled: true,
      }),
    });

    const rootRes = await fetch(`${origin}/api/roots`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: workspace, maxDepth: 2, nested: false }),
    });

    expect(rootRes.status).toBe(201);

    const projects = (await (await fetch(`${origin}/api/projects`, { headers })).json()) as { id: string }[];
    const projectId = projects[0]!.id;

    const mrsRes = await fetch(`${origin}/api/projects/${projectId}/merge-requests?refresh=1`, { headers });

    expect(mrsRes.status).toBe(200);
    const mrsBody = (await mrsRes.json()) as {
      items: { number: number; additions: number | null; deletions: number | null; changedFiles: number | null }[];
      sizeProblem: string | null;
    };

    expect(mrsBody.sizeProblem).toBeNull();
    expect(mrsBody.items.length).toBe(1);
    expect(mrsBody.items[0]).toMatchObject({ number: 42, additions: 4, deletions: 0, changedFiles: 1 });

    const changesRes = await fetch(`${origin}/api/projects/${projectId}/merge-requests/42/changes`, { headers });

    expect(changesRes.status).toBe(200);
    expect(changesRes.headers.get("x-content-type-options")).toBe("nosniff");

    const changes = (await changesRes.json()) as {
      mr: { latestRun: unknown; headSha: string };
      files: { path: string; patch: string | null }[];
    };

    expect(changes.mr.latestRun).toBeNull();
    expect(changes.files.map((file) => file.path)).toEqual(["calc.ts", hostileName]);
    expect(changes.files[0]?.patch).toContain("+  return a / b;");

    const changesUrl = `${origin}/api/projects/${projectId}/merge-requests/42/changes`;
    const mark = (viewed: boolean, headSha = changes.mr.headSha) => fetch(changesUrl, {
      method: "PUT", headers, body: JSON.stringify({ path: "calc.ts", viewed, headSha }),
    });

    expect((await mark(true)).status).toBe(200);
    expect((await mark(false, "stale")).status).toBe(409);
    expect(await (await fetch(changesUrl, { headers })).json()).toMatchObject({ viewedFiles: ["calc.ts"] });
    expect((await mark(false)).status).toBe(200);
    expect(await (await fetch(changesUrl, { headers })).json()).toMatchObject({ viewedFiles: [] });

    const startRunRes = await fetch(`${origin}/api/projects/${projectId}/merge-requests/42/runs`, {
      method: "POST",
      headers,
      body: JSON.stringify({ full: true }),
    });

    expect(startRunRes.status).toBe(202);
    const createdRun = (await startRunRes.json()) as { id: string };

    interface RunDetailShape {
      readonly state: string;
      readonly errorMessage: string | null;
      readonly attribution: {
        readonly reviewer: { readonly model: string };
        readonly judge: { readonly model: string; readonly effort: string | null };
        readonly reviewMd: { readonly origin: string };
        readonly skills: readonly { readonly name: string }[];
      };
      readonly findings: readonly { readonly id: string; readonly file: string; readonly snippet: { readonly lines: readonly unknown[] } | null }[];
    }

    let finalDetail: RunDetailShape | null = null;

    const deadline = Date.now() + 45_000;

    while (Date.now() < deadline) {
      const detailRes = await fetch(`${origin}/api/runs/${createdRun.id}`, { headers });
      const detail = (await detailRes.json()) as RunDetailShape;

      if (detail.state === "succeeded" || detail.state === "partial" || detail.state === "failed" || detail.state === "cancelled") {
        finalDetail = detail;
        break;
      }

      await Bun.sleep(250);
    }

    expect(finalDetail).not.toBeNull();

    if (finalDetail?.state !== "succeeded") {
      const logsRes = await fetch(`${origin}/api/runs/${createdRun.id}/logs`, { headers });
      const logsText = await logsRes.text();

      throw new Error(`Run ended in ${finalDetail?.state}: ${finalDetail?.errorMessage}\nLogs: ${logsText}`);
    }

    expect(finalDetail?.state).toBe("succeeded");
    expect(finalDetail?.attribution.reviewer.model).toBe("mock-reviewer-v1");
    expect(finalDetail?.attribution.judge.model).toBe("mock-judge-v1");
    expect(finalDetail?.attribution.judge.effort).toBe("high");
    expect(finalDetail?.attribution.reviewMd.origin).toBe("studio");
    expect(finalDetail?.attribution.skills.some((s) => s.name === "math-safety")).toBe(true);
    expect(finalDetail?.findings.length).toBeGreaterThanOrEqual(1);
    expect(finalDetail?.findings[0]?.snippet).not.toBeNull();
    expect(modelCalls[0]?.bodyText).toContain("Always catch division by zero bugs.");
    expect(modelCalls[0]?.bodyText).toContain("Always validate user input before dividing.");
    expect(modelCalls[0]?.bodyText).toContain("math-safety");

    const headAfter = readFileSync(join(repoDir, ".git", "HEAD"), "utf8");
    const replaceRefs = (await runner.run(["git", "replace", "-l"], { cwd: repoDir })).stdout.trim();

    expect(headAfter).toBe(headBefore);
    expect(replaceRefs).toBe("");

    const historyRes = await fetch(`${origin}/api/projects/${projectId}/merge-requests/42/commits`, { headers });

    expect(historyRes.status).toBe(200);
    expect(await historyRes.json()).toMatchObject({ commits: [{ sha: headSha }], review: { sha: headSha } });

    const findingId = finalDetail!.findings[0]!.id;
    const postRes = await fetch(`${origin}/api/findings/${findingId}/comments`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        requestId: "req-post-1",
        mode: "as_is",
        includeMarker: true,
      }),
    });

    expect(postRes.status).toBe(201);

    const dupRes = await fetch(`${origin}/api/findings/${findingId}/comments`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        requestId: "req-post-2",
        mode: "edited",
        body: "Custom edited note",
        includeMarker: true,
      }),
    });

    expect(dupRes.status).toBe(409);

    const generalRes = await fetch(`${origin}/api/projects/${projectId}/merge-requests/42/comments`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        requestId: "req-general-1",
        body: "Overall looks close, please guard divide(a, 0).",
      }),
    });

    expect(generalRes.status).toBe(201);

    const lineRes = await fetch(`${origin}/api/projects/${projectId}/merge-requests/42/line-comments`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        requestId: "req-line-1",
        headSha,
        file: "calc.ts",
        startLine: 6,
        endLine: 6,
        body: "Guard the zero divisor here.",
      }),
    });

    expect(lineRes.status).toBe(201);

    const linePost = readFileSync(ghLogPath, "utf8")
      .split("\n")
      .filter((line) => line.includes("Guard the zero divisor here."))
      .map((line) => JSON.parse((JSON.parse(line) as { stdinText: string }).stdinText) as Record<string, unknown>);

    expect(linePost).toEqual([expect.objectContaining({ path: "calc.ts", side: "RIGHT", line: 6, commit_id: headSha })]);

    const ghCalls = readFileSync(ghLogPath, "utf8");

    expect(ghCalls).toContain("Overall looks close, please guard divide(a, 0).");
  }, 60_000);
});
