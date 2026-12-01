import { MAX_INBOX_BATCH, type InboxBulkAction, type InboxItem, type InboxSource, type Priority } from "@homebase/protocol";

/**
 * How the inbox is looked at: sort, filters and search. Pure functions only (tested in test/inbox-view.test.ts);
 * the per-device store that keeps the choice lives in inboxViewStore.ts.
 */

export type InboxSort = "urgency" | "newest" | "oldest" | "sender";
export const INBOX_SORTS: Array<{ value: InboxSort; label: string }> = [
  { value: "urgency", label: "Priority + SLA" }, { value: "newest", label: "Newest" }, { value: "oldest", label: "Oldest" }, { value: "sender", label: "Sender" },
];

/** Status as the filter chips see it: new and triaged are both "open"; responded counts as done. */
export type InboxStatusFilter = "open" | "in_progress" | "snoozed" | "done";
export const INBOX_STATUSES: Array<{ value: InboxStatusFilter; label: string }> = [
  { value: "open", label: "Open" }, { value: "in_progress", label: "In progress" }, { value: "snoozed", label: "Snoozed" }, { value: "done", label: "Done" },
];

export const PRIORITIES: Priority[] = ["P0", "P1", "P2", "P3"];

/** Sources grouped the way the owner thinks of them. Agent covers background jobs and other reports from agents. */
export type InboxSourceGroup = "gmail" | "monitors" | "agents" | "other";
export const SOURCE_GROUPS: Array<{ value: InboxSourceGroup; label: string; sources: InboxSource[] }> = [
  { value: "gmail", label: "Gmail", sources: ["gmail"] },
  { value: "monitors", label: "Monitors", sources: ["monitor", "resend"] },
  { value: "agents", label: "Agents", sources: ["agent"] },
  { value: "other", label: "Other", sources: ["clickup", "calendar", "crm", "social", "manual"] },
];

export interface InboxView {
  sort: InboxSort;
  /** Each list is "any of these"; an empty list means no filter on that field. The fields combine with "and". */
  statuses: InboxStatusFilter[];
  priorities: Priority[];
  sources: InboxSourceGroup[];
  query: string;
}

/** What a device starts with: everything still to do, by priority and deadline (the inbox before filters existed). */
export const DEFAULT_INBOX_VIEW: InboxView = { sort: "urgency", statuses: ["open", "in_progress"], priorities: [], sources: [], query: "" };

export function statusOf(i: Pick<InboxItem, "status">): InboxStatusFilter {
  switch (i.status) {
    case "in_progress": return "in_progress";
    case "snoozed": return "snoozed";
    case "done": case "responded": return "done";
    default: return "open";
  }
}

export function sourceGroup(source: InboxSource): InboxSourceGroup {
  return SOURCE_GROUPS.find((g) => g.sources.includes(source))?.value ?? "other";
}

/** Every word of the search must appear in the title, the sender or the snippet (any case). */
export function matchesQuery(i: Pick<InboxItem, "title" | "sender" | "snippet">, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${i.title}\n${i.sender ?? ""}\n${i.snippet ?? ""}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

type Facet = "statuses" | "priorities" | "sources";

function passes(i: InboxItem, v: InboxView, skip?: Facet): boolean {
  if (skip !== "statuses" && v.statuses.length && !v.statuses.includes(statusOf(i))) return false;
  if (skip !== "priorities" && v.priorities.length && !v.priorities.includes(i.priority)) return false;
  if (skip !== "sources" && v.sources.length && !v.sources.includes(sourceGroup(i.source))) return false;
  return matchesQuery(i, v.query);
}

export function filterInbox(items: InboxItem[], v: InboxView): InboxItem[] {
  return items.filter((i) => passes(i, v));
}

/**
 * How many items each chip would show, given the other filters and the search: a chip's count is what the list
 * would gain or keep by turning it on.
 */
export function inboxCounts(items: InboxItem[], v: InboxView) {
  const statuses = Object.fromEntries(INBOX_STATUSES.map((s) => [s.value, 0])) as Record<InboxStatusFilter, number>;
  const priorities = Object.fromEntries(PRIORITIES.map((p) => [p, 0])) as Record<Priority, number>;
  const sources = Object.fromEntries(SOURCE_GROUPS.map((g) => [g.value, 0])) as Record<InboxSourceGroup, number>;
  for (const i of items) {
    if (passes(i, v, "statuses")) statuses[statusOf(i)]++;
    if (passes(i, v, "priorities")) priorities[i.priority]++;
    if (passes(i, v, "sources")) sources[sourceGroup(i.source)]++;
  }
  return { statuses, priorities, sources };
}

const RANK: Record<Priority, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };
const closed = (i: InboxItem) => statusOf(i) === "done";

/** Priority first, then the nearest deadline, then newest. Closed items go last, most recently closed first. */
export function byUrgency(a: InboxItem, b: InboxItem): number {
  const ca = closed(a);
  const cb = closed(b);
  if (ca !== cb) return ca ? 1 : -1;
  if (ca) return b.updatedAt - a.updatedAt;
  return RANK[a.priority] - RANK[b.priority] || (a.slaDueAt ?? Infinity) - (b.slaDueAt ?? Infinity) || b.receivedAt - a.receivedAt;
}

/** The sender's name for sorting: "Name <a@b>" gives "name", a bare address gives the address. */
export function senderKey(sender: string | null): string {
  const s = (sender ?? "").trim();
  const name = s.replace(/<[^>]*>/, "").replace(/["']/g, "").trim();
  return (name || s.replace(/[<>]/g, "")).toLowerCase();
}

export function sortInbox(items: InboxItem[], sort: InboxSort): InboxItem[] {
  const by: Record<InboxSort, (a: InboxItem, b: InboxItem) => number> = {
    urgency: byUrgency,
    newest: (a, b) => b.receivedAt - a.receivedAt,
    oldest: (a, b) => a.receivedAt - b.receivedAt,
    // No sender sorts last; the same sender keeps the queue order.
    sender: (a, b) => {
      const ka = senderKey(a.sender);
      const kb = senderKey(b.sender);
      if (!ka !== !kb) return ka ? -1 : 1;
      return ka.localeCompare(kb) || byUrgency(a, b);
    },
  };
  return [...items].sort((a, b) => by[sort](a, b) || a.id.localeCompare(b.id));
}

/** The list on screen: filtered, then sorted. */
export const inboxShown = (items: InboxItem[], v: InboxView) => sortInbox(filterInbox(items, v), v.sort);

/** True when the view differs from the default (the filter tools stay open so the owner sees why the list is short). */
export function isCustomView(v: InboxView): boolean {
  const d = DEFAULT_INBOX_VIEW;
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  return v.sort !== d.sort || !same(v.statuses, d.statuses) || v.priorities.length > 0 || v.sources.length > 0;
}

/** Turns one chip of a multi-select filter on or off. */
export function toggleIn<T extends string>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
}

/** A stored view, checked: anything unknown or malformed falls back to the default, field by field. */
export function parseInboxView(raw: string | null | undefined): InboxView {
  let o: any;
  try {
    o = raw ? JSON.parse(raw) : null;
  } catch {
    o = null;
  }
  if (!o || typeof o !== "object") return { ...DEFAULT_INBOX_VIEW };
  const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T[]): T[] =>
    Array.isArray(v) ? [...new Set(v.filter((x): x is T => allowed.includes(x)))] : fallback;
  return {
    sort: INBOX_SORTS.some((s) => s.value === o.sort) ? o.sort : DEFAULT_INBOX_VIEW.sort,
    statuses: pick(o.statuses, INBOX_STATUSES.map((s) => s.value), DEFAULT_INBOX_VIEW.statuses),
    priorities: pick(o.priorities, PRIORITIES, []),
    sources: pick(o.sources, SOURCE_GROUPS.map((g) => g.value), []),
    query: typeof o.query === "string" ? o.query.slice(0, 200) : "",
  };
}

// ---------------------------------------------------------------- selection

export interface Selection {
  ids: string[];
  /** The last item clicked on its own: the start of a Shift-click range. */
  anchor: string | null;
}
export const EMPTY_SELECTION: Selection = { ids: [], anchor: null };

/**
 * A click on a row while selecting. Plain (or Ctrl/Cmd) toggles that item; Shift adds every item from the anchor
 * to this one, in the order on screen. `order` is the list as shown.
 */
export function clickSelect(sel: Selection, id: string, order: string[], mods: { shift?: boolean } = {}): Selection {
  if (mods.shift && sel.anchor && sel.anchor !== id) {
    const a = order.indexOf(sel.anchor);
    const b = order.indexOf(id);
    if (a >= 0 && b >= 0) {
      const range = order.slice(Math.min(a, b), Math.max(a, b) + 1);
      return { ids: [...new Set([...sel.ids, ...range])], anchor: sel.anchor };
    }
  }
  const on = sel.ids.includes(id);
  return { ids: on ? sel.ids.filter((x) => x !== id) : [...sel.ids, id], anchor: id };
}

/** "Select all" means every item in the current view, nothing hidden by a filter. */
export const selectAll = (order: string[]): Selection => ({ ids: [...order], anchor: null });

/** Drops selected items the view no longer shows, so an action never touches something off screen. */
export function pruneSelection(sel: Selection, order: string[]): Selection {
  const visible = new Set(order);
  const ids = sel.ids.filter((id) => visible.has(id));
  return ids.length === sel.ids.length ? sel : { ids, anchor: sel.anchor && visible.has(sel.anchor) ? sel.anchor : null };
}

/** The selected ids in screen order (a batch reads in the order the owner saw it). */
export function selectedInOrder(sel: Selection, order: string[]): string[] {
  const on = new Set(sel.ids);
  return order.filter((id) => on.has(id));
}

// ---------------------------------------------------------------- bulk actions

/** Splits a selection into batches the hub takes (one mutation each). */
export function batches(ids: string[], size = MAX_INBOX_BATCH): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

/** Only the items an action would change (the hub skips the rest too); used for counts in buttons and confirms. */
export function affected(items: InboxItem[], action: InboxBulkAction): InboxItem[] {
  return items.filter((i) => {
    switch (action.kind) {
      case "done": return !closed(i);
      case "reopen": return closed(i) || i.status === "snoozed";
      case "snooze": return !(i.status === "snoozed" && i.snoozeUntil === action.until);
      case "priority": return i.priority !== action.priority;
    }
  });
}

export type SnoozePreset = "hour" | "tomorrow" | "nextWeek";
export const SNOOZE_PRESETS: Array<{ value: SnoozePreset; label: string }> = [
  { value: "hour", label: "1 hour" }, { value: "tomorrow", label: "Tomorrow 9:00" }, { value: "nextWeek", label: "Next week" },
];

/** When a snooze ends, in the device's time zone: an hour from now, tomorrow at 9:00, or next Monday at 9:00. */
export function snoozeUntil(preset: SnoozePreset, now: number): number {
  if (preset === "hour") return now + 3_600_000;
  const d = new Date(now);
  const days = preset === "tomorrow" ? 1 : ((8 - d.getDay()) % 7) || 7; // Monday after today
  d.setDate(d.getDate() + days);
  d.setHours(9, 0, 0, 0);
  return d.getTime();
}

/** The undo toast's words for a finished batch. */
export function bulkLabel(action: InboxBulkAction, n: number): string {
  const items = `${n} item${n === 1 ? "" : "s"}`;
  switch (action.kind) {
    case "done": return `Marked ${items} done`;
    case "reopen": return `Reopened ${items}`;
    case "snooze": return `Snoozed ${items}`;
    case "priority": return `Moved ${items} to ${action.priority}`;
  }
}
