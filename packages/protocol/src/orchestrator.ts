import { z } from "zod";
import { InboxStatus, Priority } from "./enums";

/**
 * The Orchestrator (issue #22): a built-in agent that sees all of HomeBase from the top down and hands work to the
 * other agents' sessions. It never does the work itself. Its tools run on the connector and ask the hub through
 * `orch.req` frames; the hub answers with `orch.res`. Reads are plain summaries; actions are ordinary mutations
 * the hub applies as the connector, which may never decide an approval, change a mode or pick a folder.
 */

export const ORCHESTRATOR_KEY = "orchestrator";
/** Title prefix of the phone's hands-free sessions with the Orchestrator. */
export const HANDS_FREE_TITLE = "Hands-free";

const id = z.string().min(1).max(100);
const limit = z.number().int().min(1).max(50).optional();

export const ORCH_OPS = {
  /** What needs the owner, and what happened lately: counts, recent sessions, projects, approvals, urgent inbox, agents. */
  overview: z.object({}),
  /** Sessions, newest activity first. `query` matches title, project, agent, digest and the owner's note. */
  sessions: z.object({
    query: z.string().max(200).optional(), projectId: id.optional(), agentKey: z.string().max(60).optional(),
    includeArchived: z.boolean().optional(), limit,
  }),
  /** One session: its state, the owner's "left off" note, the recap, the last messages and its pending approvals. */
  session: z.object({ threadId: id, messages: z.number().int().min(1).max(40).optional() }),
  projects: z.object({ query: z.string().max(200).optional() }),
  agents: z.object({}),
  inbox: z.object({ status: z.enum(["open", "all"]).optional(), query: z.string().max(200).optional(), limit }),
  approvals: z.object({}),
  /** Sends the owner's request into an existing session. Its agent starts (or continues) a run there. */
  send: z.object({ threadId: id, text: z.string().min(1).max(8000) }),
  /** Opens a new session with an agent, in a project when given, and sends the first request. */
  start: z.object({
    agentKey: z.string().min(1).max(60), title: z.string().min(1).max(200), text: z.string().min(1).max(8000),
    projectId: id.nullable().optional(),
  }),
  /** Asks a session's agent for a recap of where things stand (kept on the session). */
  recap: z.object({ threadId: id }),
  inbox_update: z.object({
    itemId: id, status: InboxStatus.optional(), priority: Priority.optional(),
    snoozeMinutes: z.number().int().min(5).max(7 * 24 * 60).optional(),
  }),
  /** Adds an item to the inbox (a reminder or a to-do the owner said aloud). */
  capture: z.object({ title: z.string().min(1).max(500), body: z.string().max(4000).optional(), priority: Priority.optional() }),
} as const;

export type OrchOp = keyof typeof ORCH_OPS;
export const ORCH_OP_NAMES = Object.keys(ORCH_OPS) as OrchOp[];
export const ORCH_READ_OPS: readonly OrchOp[] = ["overview", "sessions", "session", "projects", "agents", "inbox", "approvals"];
export const ORCH_ACT_OPS: readonly OrchOp[] = ["send", "start", "recap", "inbox_update", "capture"];
export const isOrchOp = (s: string): s is OrchOp => Object.prototype.hasOwnProperty.call(ORCH_OPS, s);

/** connector → hub */
export const OrchReqFrame = z.object({
  t: z.literal("orch.req"), id: z.string().min(1).max(100), op: z.string().min(1).max(40),
  /** The Orchestrator's run that asks, so actions are traced to it. */
  runId: z.string().max(100).nullable().optional(),
  args: z.record(z.string(), z.unknown()).default({}),
});
export type OrchReqFrame = z.infer<typeof OrchReqFrame>;

/** hub → connector */
export interface OrchResFrame {
  t: "orch.res";
  id: string;
  ok: boolean;
  result?: unknown;
  error?: { code: string; message: string };
}
