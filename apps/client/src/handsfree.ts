import { HANDS_FREE_TITLE, isLiveRun, ORCHESTRATOR_KEY, type Agent, type Message, type Project, type Run, type RunStatus, type Thread } from "@homebase/protocol";
import { parseCommand, type VoiceCommand } from "./voice/grammar";

/**
 * Hands-free mode (/drive), the pure parts: where an utterance goes, which session the Orchestrator
 * conversation lives in, what to read aloud when a turn ends, the words the recognizer is biased towards,
 * and the line said when hands-free starts. Unit-tested; the screen is app/drive.tsx.
 *
 * Hands-free is a conversation with the Orchestrator agent (key "orchestrator"). A few short commands are
 * handled on the phone: walking the queue (approvals, then urgent inbox), notes, and stopping. Voice never
 * decides a high-risk approval, a plan or a question; that rule lives in the screen and is unchanged.
 */

/** A Hands-free session is picked up again while it had activity this recently. */
export const HANDSFREE_REUSE_MS = 12 * 3_600_000;

// ---------------------------------------------------------------------------------------------------------
// Routing

export type HandsfreeCommand = VoiceCommand | { cmd: "queue" } | { cmd: "exit" };
export type Route = { to: "local"; command: HandsfreeCommand } | { to: "orchestrator"; text: string };

const norm = (t: string) => t.toLowerCase().replace(/[‘’]/g, "'").replace(/[.,!?;:]+/g, " ").replace(/-/g, " ").replace(/\s+/g, " ").trim();

/** Walk the queue: the approvals and urgent inbox items, read one at a time. */
const QUEUE = /^(next|next one|skip|read (me )?the queue|read (me )?my queue|read queue|the queue|queue|what'?s waiting|what is waiting|read (me )?(my )?approvals|approvals)$/;
/** Leave the screen. */
const EXIT = /^(exit|quit|exit hands free|close hands free|leave hands free)$/;
/** Hands-free off, staying on the screen. */
const STOP = /^(stop|stop listening|pause|hands free off|stop hands free|turn off hands free|stop driving mode)$/;
/**
 * Bare command words that mean the same thing in a conversation as in the queue. Anything longer, or a phrase
 * that is also ordinary conversation ("go ahead", "continue", "later", "done", "don't approve"), only acts
 * locally while the queue is being walked; otherwise the Orchestrator hears it.
 */
const BARE = /^(repeat|again|say (that|it) again|approve|approved|approve it|deny|denied|deny it|reject|snooze|snooze it)$/;

/**
 * Where an utterance goes. The rule: the phone acts only when the whole utterance is a command phrase
 * (a few words at most, matched exactly), plus "note ..." which always files a note as before. Everything
 * else, including any sentence that merely contains a command word ("can you approve the post draft for
 * tomorrow"), goes to the Orchestrator. `inQueue`: an item from the queue is being read, so the queue's
 * own words (go ahead, later, reply ...) act on it.
 */
export function routeUtterance(transcript: string, ctx: { inQueue: boolean }): Route | null {
  const text = transcript.trim();
  const t = norm(text);
  if (!t) return null;
  if (EXIT.test(t)) return { to: "local", command: { cmd: "exit" } };
  if (STOP.test(t)) return { to: "local", command: { cmd: "stop" } };
  if (t === "next" || t === "next one" || t === "skip") return { to: "local", command: { cmd: ctx.inQueue ? "next" : "queue" } };
  if (QUEUE.test(t)) return { to: "local", command: { cmd: "queue" } };
  const c = parseCommand(text);
  if (c?.cmd === "note") return { to: "local", command: c };
  if (c?.cmd === "reply") return ctx.inQueue ? { to: "local", command: c } : { to: "orchestrator", text };
  if (c && c.cmd !== "stop" && (BARE.test(t) || ctx.inQueue)) return { to: "local", command: c };
  return { to: "orchestrator", text };
}

// ---------------------------------------------------------------------------------------------------------
// The Orchestrator and its session

export type OrchestratorState = { ok: true; agent: Agent } | { ok: false; agent: Agent | null; why: "missing" | "offline" | "setup"; spoken: string };

/** The Orchestrator agent, and whether a request can go to it now. With several, an online ready one wins. */
export function orchestratorState(agents: Agent[]): OrchestratorState {
  const all = agents.filter((a) => a.key === ORCHESTRATOR_KEY);
  const ready = all.find((a) => a.status === "online" && !a.statusNote);
  if (ready) return { ok: true, agent: ready };
  const online = all.find((a) => a.status === "online");
  if (online) return { ok: false, agent: online, why: "setup", spoken: `The Orchestrator needs setting up: ${online.statusNote}.` };
  if (all[0]) return { ok: false, agent: all[0], why: "offline", spoken: "The Orchestrator is offline." };
  return { ok: false, agent: null, why: "missing", spoken: "There's no Orchestrator agent on this hub yet." };
}

/** The title of a session hands-free starts, e.g. "Hands-free · Fri 4 Dec". */
export const handsfreeTitle = (dayLabel: string) => `${HANDS_FREE_TITLE} · ${dayLabel}`;
export const isHandsfreeTitle = (title: string) => title === HANDS_FREE_TITLE || title.startsWith(`${HANDS_FREE_TITLE} · `);

type ThreadLike = Pick<Thread, "id" | "title" | "agentId" | "archived" | "createdAt" | "updatedAt" | "lastMessageAt"> & { lastAgentAt?: number | null };
const activity = (t: ThreadLike) => Math.max(t.createdAt, t.lastMessageAt ?? 0, t.lastAgentAt ?? 0);

/**
 * The session to continue: the newest Hands-free session with the Orchestrator that is not archived and had
 * activity in the last 12 hours. Null: start a new one.
 */
export function pickHandsfreeThread(threads: ThreadLike[], agentId: string | null | undefined, now: number): string | null {
  if (!agentId) return null;
  const fresh = threads
    .filter((t) => t.agentId === agentId && !t.archived && isHandsfreeTitle(t.title) && now - activity(t) <= HANDSFREE_REUSE_MS)
    .sort((a, b) => activity(b) - activity(a) || (a.id < b.id ? 1 : -1));
  return fresh[0]?.id ?? null;
}

// ---------------------------------------------------------------------------------------------------------
// A turn: what the Orchestrator is doing, and what to read aloud

export type TurnPhase = "sending" | "working" | "approval" | "offline" | "done";

/**
 * Where a turn stands. `runId`: the run the owner's message went into (the hub writes it on the message);
 * null until the hub has the message. A follow-up said while the agent works joins the same run.
 */
export function turnPhase(run: Pick<Run, "status"> | undefined, runId: string | null): TurnPhase {
  if (!runId || !run) return "sending";
  if (run.status === "waiting_approval") return "approval";
  if (run.status === "offline") return "offline";
  if (isLiveRun(run.status as RunStatus)) return "working";
  return "done";
}

/**
 * The runs a turn's messages went into, in order, each with the first of the owner's messages in it. A follow-up
 * said while the agent works joins the run; one said just after it finished starts the next run, so a turn can
 * span two. `waiting`: messages the hub has not given a run yet (still being sent, or no connector).
 */
export function turnRuns(msgIds: string[], messages: Record<string, Pick<Message, "id" | "runId"> | undefined>): { runs: Array<{ runId: string; firstMsgId: string }>; waiting: number } {
  const runs: Array<{ runId: string; firstMsgId: string }> = [];
  let waiting = 0;
  for (const id of msgIds) {
    const runId = messages[id]?.runId;
    if (!runId) waiting++;
    else if (!runs.some((r) => r.runId === runId)) runs.push({ runId, firstMsgId: id });
  }
  return { runs, waiting };
}

type MessageLike = Pick<Message, "id" | "threadId" | "role" | "text" | "runId" | "createdAt"> & { card?: Message["card"] };
const order = (a: MessageLike, b: MessageLike) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);

/**
 * The agent's words for a turn: its messages in the run, after the owner's message `afterId`, not read yet.
 * A failure (a system message) is read too. Cards other than text (an image, a note capture) are named, not read.
 */
export function turnReply(messages: MessageLike[], runId: string, afterId: string, spoken: ReadonlySet<string> = new Set()): { ids: string[]; text: string } {
  const inRun = messages.filter((m) => m.runId === runId).sort(order);
  const start = inRun.findIndex((m) => m.id === afterId);
  const ids: string[] = [];
  const parts: string[] = [];
  for (const m of inRun.slice(start + 1)) {
    if (m.role === "user" || spoken.has(m.id)) continue;
    ids.push(m.id);
    if (m.card?.type === "session_marker") continue;
    const text = m.text.trim();
    if (m.role === "system") parts.push(text ? `Something went wrong. ${text}` : "Something went wrong.");
    else if (text) parts.push(text);
  }
  return { ids, text: parts.join("\n\n") };
}

/** What is said when a turn ends without words: a failed or cancelled run, or a reply with only cards. */
export function emptyTurnLine(status: RunStatus | undefined, error?: string | null): string {
  if (status === "failed") return `The Orchestrator's run failed${error ? `: ${error}` : ""}.`;
  if (status === "cancelled") return "The Orchestrator's run was stopped.";
  return "The Orchestrator finished without saying anything.";
}

// ---------------------------------------------------------------------------------------------------------
// Recognition hints

/** Words hands-free listens for, so short commands come through even when biased towards names. */
const COMMAND_WORDS = ["Orchestrator", "Hands-free", "approve", "deny", "snooze", "read the queue"];
export const MAX_CONTEXTUAL_STRINGS = 80;

/**
 * Phrases the recognizer is biased towards: agent names, project names, the Notes agent's client names
 * (vault hints), the titles of the 30 most recent sessions, then a few command words. Deduped ignoring case,
 * long titles skipped (they do not help and use up the budget), capped at 80.
 */
export function contextualStrings(e: { agents: Agent[]; projects: Project[]; threads: ThreadLike[] }, max = MAX_CONTEXTUAL_STRINGS): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (s: string | null | undefined) => {
    const v = (s ?? "").replace(/\s+/g, " ").trim();
    if (!v || v.length > 60 || out.length >= max) return;
    const k = v.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(v);
  };
  for (const a of e.agents) add(a.name);
  for (const p of e.projects) if (!p.archived) add(p.name);
  for (const a of e.agents) for (const h of a.vault?.hints ?? []) add(h);
  const recent = e.threads.filter((t) => !t.archived && !isHandsfreeTitle(t.title) && t.title.trim().length <= 60).sort((a, b) => activity(b) - activity(a)).slice(0, 30);
  for (const t of recent) add(t.title);
  for (const w of COMMAND_WORDS) add(w);
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Spoken lines

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Hands-free is on. 2 approvals waiting, 1 urgent inbox item. What do you need?" */
export function startLine(o: { approvals: number; urgent: number; orchestrator: OrchestratorState }): string {
  const waiting = [o.approvals ? `${count(o.approvals, "approval", "approvals")} waiting` : "", o.urgent ? count(o.urgent, "urgent inbox item", "urgent inbox items") : ""].filter(Boolean);
  const queue = waiting.length ? `${waiting.join(", ")}.` : "Nothing is waiting.";
  if (!o.orchestrator.ok) return `Hands-free is on. ${queue} ${o.orchestrator.spoken} I'll read your queue instead.`;
  return `Hands-free is on. ${queue} What do you need?`;
}

/** Said when the Orchestrator cannot take a request. */
export function unavailableLine(o: Extract<OrchestratorState, { ok: false }>): string {
  return `${o.spoken} Say read the queue, or note followed by what to remember.`;
}

/** A pending approval that arrived during the conversation, said between turns. */
export function newApprovalLine(n: number, firstTitle: string, who: string): string {
  if (n === 1) return `New approval from ${who}: ${firstTitle}. Say read the queue to hear it.`;
  return `${count(n, "new approval", "new approvals")} waiting. Say read the queue to hear them.`;
}
