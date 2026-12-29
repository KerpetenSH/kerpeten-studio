import type { LogLine } from "../shared/types/api.ts";

export interface ParsedStartedEvent {
  readonly provider?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly profile?: string;
  readonly judgeProvider?: string;
  readonly judgeModel?: string;
  readonly judgeEffort?: string;
  readonly configHash?: string;
  readonly configFrom?: string;
}

export interface ParsedStderrLine {
  readonly entry: Omit<LogLine, "seq">;
  readonly phase?: string;
  readonly started?: ParsedStartedEvent;
  readonly partialNotice: boolean;
}

const ISO_LINE = /^(\d{4}-\d{2}-\d{2}T[0-9:.+-]+Z?)\s+(DEBUG|INFO|WARN|ERROR)\s+(.*)$/i;

const PHASE_MATCHERS: readonly [string, string][] = [
  ["merge request read", "config"],
  ["review started", "config"],
  ["skills listed", "config"],
  ["reviewing part", "reviewer"],
  ["reviewer ended", "judge"],
  ["judge stage started", "judge"],
  ["finding judged", "judge"],
  ["comment plan", "audit"],
];

export class LogParser {
  public static parseStderrLine(rawLine: string, nowIso = new Date().toISOString()): ParsedStderrLine {
    const trimmed = rawLine.trimEnd();
    const isoMatch = ISO_LINE.exec(trimmed);

    if (isoMatch !== null) {
      const at = isoMatch[1] ?? nowIso;
      const level = (isoMatch[2] ?? "INFO").toLowerCase();
      const rest = isoMatch[3] ?? "";
      const lower = rest.toLowerCase();
      let phase: string | undefined;

      for (const [needle, mapped] of PHASE_MATCHERS) {
        if (lower.includes(needle)) {
          phase = mapped;
          break;
        }
      }

      const started = lower.includes("review started") ? LogParser.parseStartedFields(rest) : undefined;

      return {
        entry: { at, kind: "log", level, text: rest },
        phase,
        started,
        partialNotice: false,
      };
    }

    const partialNotice = trimmed.toLowerCase().includes("partial review");

    return {
      entry: { at: nowIso, kind: "notice", level: null, text: trimmed },
      partialNotice,
    };
  }

  public static parseStartedFields(text: string): ParsedStartedEvent {
    const map = new Map<string, string>();
    const jsonStart = text.indexOf("{");

    if (jsonStart >= 0) {
      try {
        const parsed = JSON.parse(text.slice(jsonStart)) as Record<string, unknown>;

        for (const [key, value] of Object.entries(parsed)) {
          if (typeof value === "string") map.set(key, value);
        }
      } catch {
        LogParser.extractKeyValues(text, map);
      }
    } else {
      LogParser.extractKeyValues(text, map);
    }

    return {
      provider: map.get("provider"),
      model: map.get("model"),
      effort: map.get("effort"),
      profile: map.get("profile"),
      judgeProvider: map.get("judge_provider"),
      judgeModel: map.get("judge_model"),
      judgeEffort: map.get("judge_effort"),
      configHash: map.get("config_hash"),
      configFrom: map.get("config_from"),
    };
  }

  private static extractKeyValues(text: string, target: Map<string, string>): void {
    const pattern = /\b([a-z_]+)=(?:"([^"]*)"|([^\s,]+))/g;
    let match: RegExpExecArray | null;

    while ((match = pattern.exec(text)) !== null) {
      const key = match[1];
      const value = match[2] ?? match[3];

      if (key !== undefined && value !== undefined) target.set(key, value);
    }
  }
}
