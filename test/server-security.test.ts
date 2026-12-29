import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StudioApp } from "../src/app/StudioApp.ts";
import { CommandRunner } from "../src/process/CommandRunner.ts";

let dataDir = "";
let workspaceDir = "";
let app: StudioApp;
let baseUrl = "";
let launchUrl = "";
let token = "";

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "studio-server-data-"));
  workspaceDir = mkdtempSync(join(tmpdir(), "studio-server-ws-"));

  const repoDir = join(workspaceDir, "demo-repo");

  mkdirSync(repoDir, { recursive: true });
  const runner = new CommandRunner();

  await runner.run(["git", "init", "-b", "main"], { cwd: repoDir });
  await runner.run(["git", "config", "user.email", "test@example.com"], { cwd: repoDir });
  await runner.run(["git", "config", "user.name", "Test"], { cwd: repoDir });
  await runner.run(["git", "remote", "add", "origin", "git@github.com:demo/demo-repo.git"], { cwd: repoDir });
  writeFileSync(join(repoDir, "index.ts"), "export const answer = 42;\n");
  await runner.run(["git", "add", "index.ts"], { cwd: repoDir });
  await runner.run(["git", "commit", "-m", "initial"], { cwd: repoDir });

  app = new StudioApp({ port: 0, dataDir });
  const started = await app.start({ mode: "headless", port: 0, dataDir, entryArgv: [] });

  baseUrl = app.server.origin;
  launchUrl = started.url;
});

afterAll(async () => {
  await app.shutdown();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(workspaceDir, { recursive: true, force: true });
});

describe("HTTP server security & API", () => {
  test("rejects unauthenticated API calls and foreign origins", async () => {
    const unauth = await fetch(`${baseUrl}/api/projects`);

    expect(unauth.status).toBe(401);

    const foreignOrigin = await fetch(`${baseUrl}/api/projects`, {
      headers: { Origin: "https://evil.example" },
    });

    expect(foreignOrigin.status).toBe(403);
  });

  test("exchanges one-time launch nonce once and rejects replay", async () => {
    const parsed = new URL(launchUrl);
    const nonce = parsed.searchParams.get("token") ?? "";

    expect(nonce.length).toBeGreaterThan(16);

    const first = await fetch(`${baseUrl}/api/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nonce }),
    });

    expect(first.status).toBe(200);
    const body = (await first.json()) as { token: string };

    token = body.token;
    expect(token.length).toBeGreaterThan(20);

    const replay = await fetch(`${baseUrl}/api/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nonce }),
    });

    expect(replay.status).toBe(401);
  });

  test("serves built frontend assets with CSP headers", async () => {
    const res = await fetch(`${baseUrl}/`);

    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await res.text();

    expect(html).toContain("Kerpeten Studio");
  });

  test("registers workspace root, scans repos, and manages defaults & secrets safely", async () => {
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    const addRoot = await fetch(`${baseUrl}/api/roots`, {
      method: "POST",
      headers,
      body: JSON.stringify({ path: workspaceDir, maxDepth: 3, nested: false }),
    });

    expect(addRoot.status).toBe(201);

    const listProjects = await fetch(`${baseUrl}/api/projects`, { headers });

    expect(listProjects.status).toBe(200);
    const projects = (await listProjects.json()) as { id: string; name: string; sourceLabels: { config: string } }[];

    expect(projects.length).toBe(1);
    expect(projects[0]?.name).toBe("demo-repo");

    const secretPut = await fetch(`${baseUrl}/api/secrets/CUSTOM_API_TOKEN`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ value: "my-super-secret-value-123" }),
    });

    expect(secretPut.status).toBe(204);

    const secretsRes = await fetch(`${baseUrl}/api/secrets`, { headers });
    const secretsText = await secretsRes.text();

    expect(secretsRes.status).toBe(200);
    expect(secretsText).toContain("CUSTOM_API_TOKEN");
    expect(secretsText).not.toContain("my-super-secret-value-123");

    const skillCreate = await fetch(`${baseUrl}/api/defaults/skills`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "auth-check",
        description: "Ensure routes verify session auth",
        body: "Inspect every handler for session validation.",
        enabled: true,
      }),
    });

    expect(skillCreate.status).toBe(201);

    const reviewMdPut = await fetch(`${baseUrl}/api/defaults/review-md`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ content: "# Studio Rules\n- Check edge cases", enabled: true }),
    });

    expect(reviewMdPut.status).toBe(200);

    const effectiveRes = await fetch(`${baseUrl}/api/projects/${projects[0]?.id}/effective`, { headers });

    expect(effectiveRes.status).toBe(200);
    const effective = (await effectiveRes.json()) as {
      attribution: { skills: { name: string; origin: string }[]; reviewMd: { origin: string } };
    };

    expect(effective.attribution.reviewMd.origin).toBe("studio");
    expect(effective.attribution.skills.some((s) => s.name === "auth-check" && s.origin === "studio")).toBe(true);
  });

  test("guards the changes and line comment routes", async () => {
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const projects = (await (await fetch(`${baseUrl}/api/projects`, { headers })).json()) as { id: string }[];
    const base = `${baseUrl}/api/projects/${projects[0]?.id}/merge-requests/1`;
    const routes = [
      { path: "changes", method: "GET" },
      { path: "line-comments", method: "POST" },
    ];

    for (const route of routes) {
      const unauth = await fetch(`${base}/${route.path}`, { method: route.method });

      expect(unauth.status).toBe(401);

      const foreign = await fetch(`${base}/${route.path}`, {
        method: route.method,
        headers: { ...headers, Origin: "https://evil.example" },
      });

      expect(foreign.status).toBe(403);

      const unknown = await fetch(`${baseUrl}/api/projects/nope/merge-requests/1/${route.path}`, {
        method: route.method,
        headers,
      });

      expect(unknown.status).toBe(404);
    }

    const valid = { requestId: "r1", headSha: "a".repeat(40), file: "index.ts", startLine: 1, endLine: 1, body: "note" };
    const invalid = [
      { ...valid, requestId: undefined },
      { ...valid, headSha: "abc" },
      { ...valid, startLine: 0 },
      { ...valid, startLine: 2 },
      { ...valid, body: "   " },
    ];

    for (const body of invalid) {
      const res = await fetch(`${base}/line-comments`, { method: "POST", headers, body: JSON.stringify(body) });

      expect(res.status).toBe(400);
    }
  });

  test("rejects oversized request bodies with 413", async () => {
    const huge = "x".repeat(1_200_000);
    const res = await fetch(`${baseUrl}/api/defaults/review-md`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ content: huge, enabled: true }),
    });

    expect(res.status).toBe(413);
  });
});
