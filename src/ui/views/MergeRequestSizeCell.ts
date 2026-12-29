import { sizeLabel, type SizeLabel } from "../../shared/MergeRequestSize.ts";
import type { MergeRequestRecord } from "../../shared/types/api.ts";
import { h } from "../core/dom.ts";

const RANGES: Readonly<Record<SizeLabel, string>> = {
  XS: "0–9",
  S: "10–49",
  M: "50–249",
  L: "250–999",
  XL: "1,000 or more",
};

export function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

export function fileCountText(count: number): string {
  return `${formatCount(count)} ${count === 1 ? "file" : "files"}`;
}

export function renderSizeCell(mr: MergeRequestRecord, loading: boolean, problem: string | null): HTMLElement {
  if (mr.additions !== null && mr.deletions !== null && mr.changedFiles !== null) {
    const label = sizeLabel(mr.additions, mr.deletions);

    return h(
      "div",
      { className: "stack tight" },
      h(
        "span",
        { className: "row tight mono" },
        h("span", { className: "tag", title: `Size ${label}: ${RANGES[label]} changed lines` }, label),
        h("span", { className: "ok" }, `+${formatCount(mr.additions)}`),
        h("span", { className: "bad" }, `-${formatCount(mr.deletions)}`),
      ),
      h("span", { className: "subtle mono" }, fileCountText(mr.changedFiles)),
    );
  }

  if (mr.changedFiles !== null) {
    return h(
      "div",
      { className: "stack tight" },
      h("span", { className: "subtle mono" }, fileCountText(mr.changedFiles)),
      h("span", { className: "subtle mono" }, "lines unknown"),
    );
  }

  if (loading) return h("span", { className: "subtle mono" }, "Loading size…");

  return h("span", { className: "subtle mono", title: problem ?? "" }, "Size unavailable");
}
