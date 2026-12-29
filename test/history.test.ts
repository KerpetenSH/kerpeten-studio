import { expect, test } from "bun:test";
import { discussionBody, lastReview, sinceReview } from "../src/ui/views/CommitPane.ts";

const commit = (sha: string, ...parents: string[]) => ({ sha, parents, url: "", author: "", date: "", message: "" });

test("since review follows ancestry, including a side branch merged after review", () => {
  const commits = [commit("a"), commit("side", "a"), commit("b", "a"), commit("head", "b", "side")];

  expect(sinceReview(commits, "b")?.map((item) => item.sha)).toEqual(["side", "head"]);
  expect(sinceReview(commits, "head")).toEqual([]);
  expect(sinceReview(commits, "rebased")).toBeNull();
});

test("a published Kerpeten summary supplies a baseline even without Studio runs", () => {
  const sha = "f".repeat(40);
  const body = "Kerpeten review\n\n<!-- kerpeten:summary v1 head=" + sha + " -->";
  const note = { id: "1", ref: "gh", body, kind: "general" as const, file: null, startLine: null, endLine: null,
    url: null, author: "Dev", createdAt: "2026-12-29T08:00:00Z" };
  const threads = [{ ...note, notes: [note], resolved: null }];

  expect(lastReview({ commits: [], review: null }, threads, [])?.sha).toBe(sha);
  expect(discussionBody(body)).toBe("Kerpeten review");
  expect(lastReview({ commits: [], review: { sha: "local", date: "2026-12-29T09:00:00Z" } }, threads, [])?.sha).toBe("local");
});
