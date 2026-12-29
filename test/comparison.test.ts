import { expect, test } from "bun:test";
import { changedSpan, comparePatch } from "../src/ui/views/Comparison.ts";

const patch = "@@ -8,4 +8,3 @@ first\n old\n-a\n-b\n+c\n end\n@@ -21 +20,2 @@ second\n foo\n+bar";

test("split keeps opposite line numbers aligned across gaps and hunk boundaries", () => {
  const rows = comparePatch(patch, true);

  expect(rows.map((row) => [row.left?.oldLine, row.right?.newLine])).toEqual([
    [8, 8], [9, 9], [10, undefined], [11, 10], [21, 20], [undefined, 21],
  ]);
  expect(rows.filter((row) => row.change)).toHaveLength(2);
  expect(rows.filter((row) => row.header)).toHaveLength(2);
});

test("unified preserves patch order and all comment targets", () => {
  const rows = comparePatch(patch, false);

  expect(rows.map((row) => (row.right ?? row.left)?.text)).toEqual(["old", "a", "b", "c", "end", "foo", "bar"]);
  expect(rows.filter((row) => row.change)).toHaveLength(2);
  expect(rows.filter((row) => row.right).map((row) => row.right?.newLine)).toEqual([8, 9, 10, 20, 21]);
});

test("comparison highlights just the replacement and keeps emoji intact", () => {
  expect(changedSpan("foo(old)", "foo(new)")).toEqual([4, 7]);
  expect(changedSpan("foo🙂()", "foo😁()")).toEqual([3, 5]);
  expect(changedSpan("abc", "abc")).toBeNull();
  expect(changedSpan("abc", "xyz")).toBeNull();
});
