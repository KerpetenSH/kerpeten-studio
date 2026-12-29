export type SizeLabel = "XS" | "S" | "M" | "L" | "XL";

const LIMITS: readonly (readonly [SizeLabel, number])[] = [
  ["XS", 10],
  ["S", 50],
  ["M", 250],
  ["L", 1000],
];

export function sizeLabel(additions: number, deletions: number): SizeLabel {
  const lines = additions + deletions;

  return LIMITS.find(([, limit]) => lines < limit)?.[0] ?? "XL";
}
