import {
  ORCHESTRATOR_KEY, ORCH_OPS, buildSessionRows, digestText, isLiveRun, isOrchOp, newId, searchSessions,
  type Agent, type Approval, type InboxItem, type Message, type OrchOp, type OrchReqFrame, type Project, type Run, type SessionRow, type Thread,
} from "@homebase/protocol";
import { z } from "zod";
import { queryEntities, readEntity } from "./tables";
import type { Peer, WorkspaceHub } from "./WorkspaceHub";

/**
 * The hub's half of the Orchestrator (issue #22). A connector asks with `orch.req`; reads come back as short
 * summaries, and actions are ordinary mutations applied as that connector. A connector is a device that may never
 * approve, so nothing here can decide an approval, change a mode, pick a folder or touch a device. The Orchestrator
 * cannot write into its own sessions, so it cannot set itself going.
 */

const MAX_TEXT = 1200;
const RECENT_MESSAGES = 3000;

type Ctx = { hub: WorkspaceHub; peer: Peer; runId: string | null };
type Args<O extends OrchOp> = z.infer<(typeof ORCH_OPS)[O]>;

export class OrchError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

/** "3 min ago", "2 h ago", "yesterday", "4 days ago": a spoken sense of time that needs no clock on the other side. */
export function ago(at: number | null | undefined, now: number): string | null {
  if (at == null) return null;
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 90) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

/** "overdue by 2 h", "in 40 min", or null when there is no deadline. */
export function due(at: number | null | undefined, now: number): string | null {
  if (at == null) return null;
  const span = ago(now - Math.abs(at - now), now)!.replace(/ ago$/, "").replace("yesterday", "1 day");
  if (span === "just now") return at < now ? "overdue just now" : "due now";
  return at < now ? `overdue by ${span}` : `in ${span}`;
}

const clip = (s: string | null | undefined, max = MAX_TEXT) => (s ? digestText(s, max) : null);
const byId = <T extends { id: string }>(xs: T[]) => Object.fromEntries(xs.map((x) => [x.id, x])) as Record<string, T>;
const isOpenItem = (i: InboxItem) => i.status !== "done" && i.status !== "responded" && i.status !== "snoozed";
const PRIO: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

function sources(hub: WorkspaceHub) {
  const s = hub.store;
  const agents = byId(queryEntities<Agent>(s, "agents"));
  const projects = byId(queryEntities<Project>(s, "projects"));
  const threads = queryEntities<Thread>(s, "threads");
  const approvals = queryEntities<Approval>(s, "approvals", "WHERE status = 'pending'");
  const runs = queryEntities<Run>(s, "runs", "WHERE status IN ('queued','starting','running','waiting_approval')");
  return { agents, projects, threads, approvals, runs };
}

function sessionLine(row: SessionRow, now: number) {
  const t = row.thread;
  return {
    threadId: t.id, title: t.title, project: row.project?.name ?? "Unsorted", projectId: row.project?.id ?? null,
    agent: row.agent?.name ?? null, agentKey: row.agent?.key ?? null, status: row.status,
    waitingOn: row.waitingOn, lastActivity: ago(row.lastAt, now), archived: t.archived || undefined,
    leftOff: row.left.text ? { from: row.left.source, text: clip(row.left.text, 400), stale: row.left.stale || undefined } : null,
  };
}

function approvalLine(a: Approval, agents: Record<string, Agent>, threads: Record<string, Thread>, runs: Record<string, Run>, now: number) {
  const run = runs[a.runId];
  const th = run?.threadId ? threads[run.threadId] : undefined;
  return {
    approvalId: a.id, kind: a.kind, title: a.title, risk: a.risk, agent: (a.agentId && agents[a.agentId]?.name) || null,
    session: th ? { threadId: th.id, title: th.title } : null, summary: clip(a.summary, 300), requested: ago(a.requestedAt, now),
  };
}

function inboxLine(i: InboxItem, now: number) {
  return {
    itemId: i.id, priority: i.priority, status: i.status, source: i.source, title: i.title, from: i.sender, client: i.clientLabel,
    snippet: clip(i.snippet, 240), due: due(i.slaDueAt, now),
    received: ago(i.receivedAt, now), linkedThreadId: i.linkedThreadId,
  };
}

function orchestratorAgentIds(agents: Record<string, Agent>): Set<string> {
  return new Set(Object.values(agents).filter((a) => a.key === ORCHESTRATOR_KEY).map((a) => a.id));
}

// ---------------------------------------------------------------- reads

function overview(c: Ctx) {
  const now = c.hub.now();
  const { agents, projects, threads, approvals, runs } = sources(c.hub);
  const own = orchestratorAgentIds(agents);
  const rows = buildSessionRows({ threads: threads.filter((t) => !t.archived && !own.has(t.agentId ?? "")), projects, agents, runs, approvals })
    .sort((a, b) => b.lastAt - a.lastAt);
  const items = queryEntities<InboxItem>(c.hub.store, "inbox_items").filter(isOpenItem).sort((a, b) => PRIO[a.priority] - PRIO[b.priority] || (a.slaDueAt ?? Infinity) - (b.slaDueAt ?? Infinity));
  const thMap = byId(threads);
  const runMap = byId(runs);
  return {
    now: new Date(now).toISOString(),
    counts: {
      pendingApprovals: approvals.length, openInbox: items.length, urgentInbox: items.filter((i) => i.priority === "P0" || i.priority === "P1").length,
      running: rows.filter((r) => r.status === "running").length, waiting: rows.filter((r) => r.status === "waiting").length,
      failed: rows.filter((r) => r.status === "failed").length, unread: rows.filter((r) => r.unread).length,
    },
    approvals: approvals.slice(0, 10).map((a) => approvalLine(a, agents, thMap, runMap, now)),
    urgentInbox: items.filter((i) => i.priority === "P0" || i.priority === "P1").slice(0, 8).map((i) => inboxLine(i, now)),
    needsYou: rows.filter((r) => r.status === "waiting" || r.status === "failed").slice(0, 8).map((r) => sessionLine(r, now)),
    recentSessions: rows.slice(0, 12).map((r) => sessionLine(r, now)),
    projects: Object.values(projects).filter((p) => !p.archived).map((p) => ({ projectId: p.id, name: p.name })),
    agents: Object.values(agents).filter((a) => a.key !== ORCHESTRATOR_KEY).map((a) => ({ key: a.key, name: a.name, status: a.status, note: a.statusNote ?? null })),
  };
}

function sessions(c: Ctx, a: Args<"sessions">) {
  const now = c.hub.now();
  const { agents, projects, threads, approvals, runs } = sources(c.hub);
  const own = orchestratorAgentIds(agents);
  let list = threads.filter((t) => (a.includeArchived || !t.archived) && !own.has(t.agentId ?? ""));
  if (a.projectId) list = list.filter((t) => (t.projectId ?? null) === a.projectId);
  if (a.agentKey) list = list.filter((t) => t.agentId && agents[t.agentId]?.key === a.agentKey);
  const rows = buildSessionRows({ threads: list, projects, agents, runs, approvals });
  const max = a.limit ?? 15;
  if (!a.query?.trim()) return { sessions: rows.sort((x, y) => y.lastAt - x.lastAt).slice(0, max).map((r) => sessionLine(r, now)) };
  const ids = new Set(list.map((t) => t.id));
  const messages = queryEntities<Message>(c.hub.store, "messages", "ORDER BY created_at DESC LIMIT ?", RECENT_MESSAGES).filter((m) => ids.has(m.threadId));
  const hits = searchSessions(rows, a.query, messages).sort((x, y) => y.score - x.score || y.row.lastAt - x.row.lastAt).slice(0, max);
  return {
    query: a.query,
    sessions: hits.map((h) => ({ ...sessionLine(h.row, now), matched: h.hit ? { in: h.hit.field, text: h.hit.snippet } : { in: "title" } })),
  };
}

function session(c: Ctx, a: Args<"session">) {
  const now = c.hub.now();
  const th = readEntity<Thread>(c.hub.store, "threads", a.threadId);
  if (!th) throw new OrchError("not_found", "No session with that id. Look it up with sessions first.");
  const { agents, projects, approvals, runs } = sources(c.hub);
  const [row] = buildSessionRows({ threads: [th], projects, agents, runs: queryEntities<Run>(c.hub.store, "runs", "WHERE thread_id = ? ORDER BY created_at DESC LIMIT 3", th.id), approvals });
  const msgs = queryEntities<Message>(c.hub.store, "messages", "WHERE thread_id = ? ORDER BY created_at DESC LIMIT ?", th.id, a.messages ?? 10).reverse();
  const live = runs.find((r) => r.threadId === th.id && isLiveRun(r.status));
  const runIds = new Set(queryEntities<Run>(c.hub.store, "runs", "WHERE thread_id = ? ORDER BY created_at DESC LIMIT 5", th.id).map((r) => r.id));
  return {
    ...sessionLine(row, now),
    note: th.note ?? null, recap: clip(th.recap, 2000), recapWritten: ago(th.recapAt, now), digest: th.summary ?? null,
    working: !!live, runStatus: live?.status ?? th.lastRunStatus ?? null,
    pendingApprovals: approvals.filter((x) => runIds.has(x.runId)).map((x) => ({ approvalId: x.id, title: x.title, risk: x.risk, kind: x.kind })),
    messages: msgs.map((m) => ({ role: m.role, at: ago(m.createdAt, now), text: clip(m.text) ?? (m.card ? `[${m.card.type} card]` : "") })),
  };
}

function projectsOp(c: Ctx, a: Args<"projects">) {
  const now = c.hub.now();
  const { agents, projects, threads } = sources(c.hub);
  const q = a.query?.toLowerCase().trim();
  return {
    projects: Object.values(projects)
      .filter((p) => !p.archived && (!q || p.name.toLowerCase().includes(q) || (p.description ?? "").toLowerCase().includes(q)))
      .map((p) => {
        const mine = threads.filter((t) => t.projectId === p.id && !t.archived);
        const last = Math.max(0, ...mine.map((t) => t.lastMessageAt ?? t.createdAt));
        return {
          projectId: p.id, name: p.name, description: clip(p.description, 300), defaultAgent: (p.defaultAgentId && agents[p.defaultAgentId]?.key) || null,
          sessions: mine.length, lastActivity: last ? ago(last, now) : null,
        };
      }),
  };
}

function agentsOp(c: Ctx) {
  const { agents } = sources(c.hub);
  return {
    agents: Object.values(agents).filter((a) => a.key !== ORCHESTRATOR_KEY).map((a) => ({
      key: a.key, name: a.name, description: a.description, status: a.status, note: a.statusNote ?? null, capabilities: a.capabilities.slice(0, 12),
    })),
  };
}

function inboxOp(c: Ctx, a: Args<"inbox">) {
  const now = c.hub.now();
  let items = queryEntities<InboxItem>(c.hub.store, "inbox_items", "ORDER BY received_at DESC LIMIT 500");
  if ((a.status ?? "open") === "open") items = items.filter(isOpenItem);
  const q = a.query?.toLowerCase().trim();
  if (q) items = items.filter((i) => [i.title, i.snippet, i.sender, i.clientLabel].some((v) => v?.toLowerCase().includes(q)));
  items.sort((x, y) => PRIO[x.priority] - PRIO[y.priority] || (x.slaDueAt ?? Infinity) - (y.slaDueAt ?? Infinity));
  return { total: items.length, items: items.slice(0, a.limit ?? 15).map((i) => inboxLine(i, now)) };
}

function approvalsOp(c: Ctx) {
  const now = c.hub.now();
  const { agents, threads, approvals, runs } = sources(c.hub);
  return {
    note: "You cannot approve or deny. The owner decides on the phone (in hands-free mode by saying approve or deny when it is read out) or in the app.",
    approvals: approvals.map((a) => approvalLine(a, agents, byId(threads), byId(runs), now)),
  };
}

// ---------------------------------------------------------------- actions

/** Applies one mutation as the connector. It may never approve, so the handlers refuse anything that needs that. */
function apply(c: Ctx, name: string, args: unknown) {
  const ack: any = c.hub.mutate({ id: c.peer.id, canApprove: false }, newId("mut"), name, args);
  if (!ack.ok) throw new OrchError(ack.error?.code ?? "failed", ack.error?.message ?? "The hub refused that.");
  return ack;
}

function trace(c: Ctx, op: OrchOp, subjectType: string, subjectId: string, detail: Record<string, unknown>) {
  c.hub.commit(c.peer.id, null, (tx) => tx.audit(`orchestrator.${op}`, subjectType, subjectId, { runId: c.runId, ...detail }));
}

/** The words that go into another agent's session: marked as relayed, so the owner and that agent can tell. */
export const relayed = (text: string) => `${text.trim()}\n\n(Relayed by the Orchestrator from the owner's hands-free conversation.)`;

function targetThread(c: Ctx, threadId: string): { th: Thread; agent: Agent } {
  const th = readEntity<Thread>(c.hub.store, "threads", threadId);
  if (!th) throw new OrchError("not_found", "No session with that id. Look it up with sessions first.");
  const agent = th.agentId ? readEntity<Agent>(c.hub.store, "agents", th.agentId) : undefined;
  if (!agent) throw new OrchError("invalid_args", "That session has no agent to hand work to.");
  if (agent.key === ORCHESTRATOR_KEY) throw new OrchError("forbidden", "That is one of your own sessions. Hand work to another agent's session.");
  return { th, agent };
}

function send(c: Ctx, a: Args<"send">) {
  const { th, agent } = targetThread(c, a.threadId);
  if (th.archived) apply(c, "thread.update", { threadId: th.id, archived: false });
  const messageId = newId("msg");
  apply(c, "message.send", { threadId: th.id, messageId, text: relayed(a.text), source: "text" });
  trace(c, "send", "thread", th.id, { messageId, agent: agent.key });
  const run = queryEntities<Run>(c.hub.store, "runs", "WHERE thread_id = ? ORDER BY created_at DESC LIMIT 1", th.id)[0];
  return {
    sent: true, threadId: th.id, title: th.title, agent: agent.name, agentOnline: agent.status === "online",
    runStatus: run?.status ?? null, note: agent.status === "online" ? null : `${agent.name} is offline; it will pick this up when its connector is back.`,
  };
}

function start(c: Ctx, a: Args<"start">) {
  if (a.agentKey === ORCHESTRATOR_KEY) throw new OrchError("forbidden", "Hand work to another agent, not to yourself.");
  const agent = queryEntities<Agent>(c.hub.store, "agents", "WHERE key = ?", a.agentKey)[0];
  if (!agent) throw new OrchError("not_found", `No agent "${a.agentKey}". Call agents for the list.`);
  if (a.projectId && !readEntity<Project>(c.hub.store, "projects", a.projectId)) throw new OrchError("not_found", "No project with that id. Call projects for the list.");
  const threadId = newId("thr");
  apply(c, "thread.create", { threadId, title: a.title, agentId: agent.id, projectId: a.projectId ?? null });
  const messageId = newId("msg");
  apply(c, "message.send", { threadId, messageId, text: relayed(a.text), source: "text" });
  trace(c, "start", "thread", threadId, { messageId, agent: agent.key, projectId: a.projectId ?? null });
  return { started: true, threadId, title: a.title, agent: agent.name, agentOnline: agent.status === "online" };
}

function recap(c: Ctx, a: Args<"recap">) {
  const { th } = targetThread(c, a.threadId);
  apply(c, "thread.recap", { threadId: th.id, messageId: newId("msg") });
  trace(c, "recap", "thread", th.id, {});
  return { asked: true, threadId: th.id, note: "The recap is written by that session's agent; call wait on this session for it, then read it with session." };
}

function inboxUpdate(c: Ctx, a: Args<"inbox_update">) {
  const item = readEntity<InboxItem>(c.hub.store, "inbox_items", a.itemId);
  if (!item) throw new OrchError("not_found", "No inbox item with that id.");
  const snooze = a.snoozeMinutes ? { status: "snoozed" as const, snoozeUntil: c.hub.now() + a.snoozeMinutes * 60_000 } : {};
  apply(c, "inbox.update", { itemId: item.id, ...(a.status ? { status: a.status } : {}), ...(a.priority ? { priority: a.priority } : {}), ...snooze });
  trace(c, "inbox_update", "inbox_item", item.id, { status: snooze.status ?? a.status ?? null, priority: a.priority ?? null });
  const after = readEntity<InboxItem>(c.hub.store, "inbox_items", item.id)!;
  return { updated: true, itemId: item.id, title: item.title, status: after.status, priority: after.priority };
}

function capture(c: Ctx, a: Args<"capture">) {
  const itemId = newId("inb");
  apply(c, "inbox.capture", { itemId, title: a.title, body: a.body, priority: a.priority ?? "P2" });
  trace(c, "capture", "inbox_item", itemId, {});
  return { added: true, itemId, title: a.title };
}

const HANDLERS: { [O in OrchOp]: (c: Ctx, a: Args<O>) => unknown } = {
  overview: (c) => overview(c), sessions, session, projects: projectsOp, agents: (c) => agentsOp(c), inbox: inboxOp, approvals: (c) => approvalsOp(c),
  send, start, recap, inbox_update: inboxUpdate, capture,
};

/** Runs one request. Exported for tests; the socket path is `onOrchRequest`. */
export function runOrch(hub: WorkspaceHub, peer: Peer, op: string, args: unknown, runId: string | null = null): unknown {
  if (peer.role !== "connector") throw new OrchError("forbidden", "Only a connector may ask on the Orchestrator's behalf.");
  if (!isOrchOp(op)) throw new OrchError("unknown_op", `Unknown operation "${op}"`);
  const parsed = ORCH_OPS[op].safeParse(args ?? {});
  if (!parsed.success) throw new OrchError("invalid_args", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  // Only the connector that hosts the Orchestrator may read the whole workspace or act through it.
  const own = queryEntities<Agent>(hub.store, "agents", "WHERE key = ? AND connector_id = ?", ORCHESTRATOR_KEY, peer.id);
  if (!own.length) throw new OrchError("forbidden", "This connector does not host the Orchestrator.");
  return (HANDLERS[op] as (c: Ctx, a: unknown) => unknown)({ hub, peer, runId }, parsed.data);
}

export function onOrchRequest(hub: WorkspaceHub, peer: Peer, frame: OrchReqFrame) {
  try {
    const result = runOrch(hub, peer, frame.op, frame.args, frame.runId ?? null);
    let payload = { t: "orch.res", id: frame.id, ok: true, result };
    if (JSON.stringify(payload).length > 900_000) payload = { t: "orch.res", id: frame.id, ok: false, error: { code: "too_large", message: "That answer is too large. Narrow the request." } } as any;
    peer.send(payload);
  } catch (err) {
    const e = err instanceof OrchError ? err : new OrchError("internal", (err as Error).message);
    if (!(err instanceof OrchError)) console.error("[hub] orchestrator request failed", frame.op, err);
    peer.send({ t: "orch.res", id: frame.id, ok: false, error: { code: e.code, message: e.message.slice(0, 480) } });
  }
}
