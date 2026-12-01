import type { RunEvent } from "@homebase/protocol";

/**
 * Sub-agents of a run, read from its events. The connector tags everything a sub-agent does with the id of
 * the Agent tool call that started it (`parentToolUseId`); that call's result is the sub-agent's final report.
 * Pure, so it is tested.
 */
export type SubagentStatus = "running" | "done" | "failed" | "stopped";

export interface Subagent {
  /** The Agent tool call's id. */
  id: string;
  title: string;
  /** The kind of helper the agent asked for ("Explore", "general-purpose"), when it named one. */
  type: string | null;
  prompt: string;
  model: string | null;
  status: SubagentStatus;
  startedAt: number;
  endedAt: number | null;
  /** Tool calls the sub-agent made so far. */
  steps: number;
  /** What it is doing now (its latest tool call), or did last. */
  current: string | null;
  report: string | null;
  /** Its own events, in order: the timeline shown when it is opened. */
  events: RunEvent[];
}

export const SUBAGENT_TOOLS = new Set(["Agent", "Task"]);

const str = (v: unknown) => (typeof v === "string" ? v : "");

export function deriveSubagents(events: RunEvent[], runLive: boolean): Subagent[] {
  const byId = new Map<string, Subagent>();
  const order: Subagent[] = [];
  for (const e of events) {
    const d = (e.data ?? {}) as Record<string, unknown>;
    const parent = str(d.parentToolUseId);
    if (e.kind === "tool_call" && SUBAGENT_TOOLS.has(str(d.tool)) && str(d.toolUseId)) {
      const input = (d.input && typeof d.input === "object" ? d.input : {}) as Record<string, unknown>;
      const s: Subagent = {
        id: str(d.toolUseId), title: str(input.description) || str(d.title).replace(/^Sub-agent:\s*/, "") || "Sub-agent",
        type: str(input.subagent_type) || null, prompt: str(input.prompt), model: str(input.model) || null,
        status: "running", startedAt: e.at, endedAt: null, steps: 0, current: null, report: null, events: [],
      };
      byId.set(s.id, s);
      order.push(s);
      continue;
    }
    if (e.kind === "tool_result" && byId.has(str(d.toolUseId)) && !parent) {
      const s = byId.get(str(d.toolUseId))!;
      s.status = d.isError ? "failed" : "done";
      s.endedAt = e.at;
      s.report = str(d.output) || null;
      continue;
    }
    const s = parent ? byId.get(parent) : undefined;
    if (!s) continue;
    s.events.push(e);
    if (e.kind === "tool_call") {
      s.steps += 1;
      s.current = str(d.title) || str(d.tool) || null;
    }
  }
  // The run ended without the sub-agent's report: it was cut off (cancelled, failed, or the connector restarted).
  if (!runLive) for (const s of order) if (s.status === "running") s.status = "stopped";
  return order;
}

export function subagentCounts(list: Subagent[]): { total: number; running: number; done: number; failed: number } {
  return {
    total: list.length,
    running: list.filter((s) => s.status === "running").length,
    done: list.filter((s) => s.status === "done").length,
    failed: list.filter((s) => s.status === "failed" || s.status === "stopped").length,
  };
}

/** "4s", "2m 05s", "1h 03m". */
export function elapsed(from: number, to: number): string {
  const s = Math.max(0, Math.round((to - from) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}
