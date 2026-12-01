import { describe, expect, it } from "vitest";
import type { InboxItem } from "@homebase/protocol";
import {
  DEFAULT_INBOX_VIEW, EMPTY_SELECTION, affected, batches, bulkLabel, clickSelect, filterInbox, inboxCounts, inboxShown, isCustomView, matchesQuery,
  parseInboxView, pruneSelection, selectAll, selectedInOrder, senderKey, snoozeUntil, sortInbox, sourceGroup, statusOf, toggleIn, type InboxView,
} from "../src/inboxView";

const T0 = Date.UTC(2026, 10, 18, 15, 0, 0);
let n = 0;
function item(p: Partial<InboxItem>): InboxItem {
  n++;
  return {
    id: `inb_${String(n).padStart(3, "0")}`, source: "gmail", externalId: null, externalUrl: null, title: `Item ${n}`, snippet: null, body: null,
    sender: null, clientLabel: null, priority: "P2", status: "new", triageReason: null, assignedAgentId: null, linkedThreadId: null, linkedRunId: null,
    slaPolicyId: null, slaDueAt: null, slaWarnAt: null, slaState: "none", respondedAt: null, snoozeUntil: null,
    receivedAt: T0, createdAt: T0, updatedAt: T0, ...p,
  };
}
const view = (p: Partial<InboxView> = {}): InboxView => ({ ...DEFAULT_INBOX_VIEW, ...p });
const ids = (list: InboxItem[]) => list.map((i) => i.id);

function sample() {
  n = 0;
  return {
    urgentMail: item({ title: "Checkout charges tax twice", sender: "Renee <renee@shop.example>", snippet: "Two customers emailed", priority: "P0", slaDueAt: T0 + 3_600_000, receivedAt: T0 - 5_000 }),
    quote: item({ title: "Quote request", sender: "Priya <priya@dental.example>", priority: "P1", slaDueAt: T0 + 7_200_000, receivedAt: T0 - 60_000 }),
    monitor: item({ source: "monitor", title: "Form check FAILED", sender: "Form monitor", priority: "P1", slaDueAt: T0 + 1_800_000, status: "in_progress", receivedAt: T0 - 1_000 }),
    job: item({ source: "agent", title: "Background job finished", priority: "P3", receivedAt: T0 - 120_000 }),
    snoozed: item({ title: "Hero photo swap", sender: "dana@realty.example", priority: "P3", status: "snoozed", snoozeUntil: T0 + 3_600_000, receivedAt: T0 - 300_000 }),
    done: item({ source: "clickup", title: "Old task", priority: "P2", status: "done", updatedAt: T0 - 10, receivedAt: T0 - 900_000 }),
    responded: item({ title: "Invoice split", sender: "Marcus <marcus@outfitters.example>", priority: "P2", status: "responded", updatedAt: T0 - 5, receivedAt: T0 - 800_000 }),
  };
}

describe("filters", () => {
  it("maps statuses and sources onto the chips", () => {
    expect(["new", "triaged", "in_progress", "snoozed", "done", "responded"].map((s) => statusOf({ status: s as any }))).toEqual(["open", "open", "in_progress", "snoozed", "done", "done"]);
    expect(sourceGroup("gmail")).toBe("gmail");
    expect(sourceGroup("resend")).toBe("monitors");
    expect(sourceGroup("agent")).toBe("agents");
    expect(sourceGroup("manual")).toBe("other");
  });

  it("shows everything still to do by default", () => {
    const s = sample();
    expect(ids(filterInbox(Object.values(s), view())).sort()).toEqual(ids([s.urgentMail, s.quote, s.monitor, s.job]).sort());
  });

  it("combines status, priority and source, each as any-of", () => {
    const s = sample();
    const all = Object.values(s);
    expect(ids(filterInbox(all, view({ statuses: [], priorities: ["P3"] })))).toEqual(ids([s.job, s.snoozed]));
    expect(ids(filterInbox(all, view({ statuses: [], priorities: ["P3"], sources: ["gmail"] })))).toEqual([s.snoozed.id]);
    expect(ids(filterInbox(all, view({ statuses: ["snoozed", "done"] })))).toEqual(ids([s.snoozed, s.done, s.responded]));
    expect(ids(filterInbox(all, view({ priorities: ["P1"], sources: ["monitors"] })))).toEqual([s.monitor.id]);
  });

  it("searches title, sender and snippet, every word, any case", () => {
    const s = sample();
    expect(matchesQuery(s.urgentMail, "TAX")).toBe(true);
    expect(matchesQuery(s.urgentMail, "renee customers")).toBe(true); // sender + snippet
    expect(matchesQuery(s.urgentMail, "renee refund")).toBe(false);
    expect(matchesQuery(s.urgentMail, "   ")).toBe(true);
    expect(ids(filterInbox(Object.values(s), view({ statuses: [], query: "example" })))).toEqual(ids([s.urgentMail, s.quote, s.snoozed, s.responded]));
  });

  it("counts each chip with the other filters applied", () => {
    const s = sample();
    const c = inboxCounts(Object.values(s), view({ sources: ["gmail"] }));
    expect(c.statuses).toEqual({ open: 2, in_progress: 0, snoozed: 1, done: 1 });
    expect(c.priorities).toEqual({ P0: 1, P1: 1, P2: 0, P3: 0 });
    expect(c.sources).toEqual({ gmail: 2, monitors: 1, agents: 1, other: 0 });
  });

  it("toggles chips and tells a custom view from the default", () => {
    expect(toggleIn(["open"], "done")).toEqual(["open", "done"]);
    expect(toggleIn(["open", "done"], "open")).toEqual(["done"]);
    expect(isCustomView(view())).toBe(false);
    expect(isCustomView(view({ statuses: ["in_progress", "open"] }))).toBe(false);
    expect(isCustomView(view({ query: "tax" }))).toBe(false); // a search is not a filter setting
    expect(isCustomView(view({ sort: "newest" }))).toBe(true);
    expect(isCustomView(view({ priorities: ["P0"] }))).toBe(true);
  });
});

describe("sort", () => {
  it("by priority and SLA: priority, then nearest deadline; closed last, latest closed first", () => {
    const s = sample();
    expect(ids(sortInbox(Object.values(s), "urgency"))).toEqual(ids([s.urgentMail, s.monitor, s.quote, s.job, s.snoozed, s.responded, s.done]));
  });

  it("by newest and oldest received", () => {
    const s = sample();
    const all = Object.values(s);
    expect(ids(sortInbox(all, "newest"))).toEqual(ids([s.monitor, s.urgentMail, s.quote, s.job, s.snoozed, s.responded, s.done]));
    expect(ids(sortInbox(all, "oldest"))).toEqual(ids([s.done, s.responded, s.snoozed, s.job, s.quote, s.urgentMail, s.monitor]));
  });

  it("by sender name, no sender last", () => {
    const s = sample();
    expect(senderKey("Renee <renee@shop.example>")).toBe("renee");
    expect(senderKey("\"Dr. Raman\" <a@b.example>")).toBe("dr. raman");
    expect(senderKey("dana@realty.example")).toBe("dana@realty.example");
    expect(senderKey(null)).toBe("");
    expect(ids(sortInbox(Object.values(s), "sender"))).toEqual(ids([s.snoozed, s.monitor, s.responded, s.quote, s.urgentMail, s.job, s.done]));
  });

  it("does not change the list it is given", () => {
    const s = sample();
    const all = Object.values(s);
    const before = ids(all);
    sortInbox(all, "oldest");
    expect(ids(all)).toEqual(before);
    expect(ids(inboxShown(all, view()))).toEqual(ids([s.urgentMail, s.monitor, s.quote, s.job]));
  });
});

describe("stored view", () => {
  it("round-trips and falls back field by field", () => {
    const v = view({ sort: "sender", statuses: ["done"], priorities: ["P0", "P1"], sources: ["gmail"], query: "tax" });
    expect(parseInboxView(JSON.stringify(v))).toEqual(v);
    expect(parseInboxView(null)).toEqual(DEFAULT_INBOX_VIEW);
    expect(parseInboxView("not json")).toEqual(DEFAULT_INBOX_VIEW);
    expect(parseInboxView(JSON.stringify({ sort: "loudest", statuses: ["open", "bogus", "open"], priorities: "P0", sources: ["gmail", 3] })))
      .toEqual({ ...DEFAULT_INBOX_VIEW, statuses: ["open"], sources: ["gmail"] });
  });
});

describe("selection", () => {
  const order = ["a", "b", "c", "d", "e"];

  it("toggles one item at a time and remembers the anchor", () => {
    let sel = clickSelect(EMPTY_SELECTION, "b", order);
    expect(sel).toEqual({ ids: ["b"], anchor: "b" });
    sel = clickSelect(sel, "d", order);
    expect(sel).toEqual({ ids: ["b", "d"], anchor: "d" });
    sel = clickSelect(sel, "b", order);
    expect(sel).toEqual({ ids: ["d"], anchor: "b" });
  });

  it("Shift-click adds the range from the anchor, either direction", () => {
    const sel = clickSelect({ ids: ["b"], anchor: "b" }, "d", order, { shift: true });
    expect(selectedInOrder(sel, order)).toEqual(["b", "c", "d"]);
    const back = clickSelect({ ids: ["e"], anchor: "e" }, "c", order, { shift: true });
    expect(selectedInOrder(back, order)).toEqual(["c", "d", "e"]);
    // No anchor yet: a plain toggle.
    expect(clickSelect(EMPTY_SELECTION, "c", order, { shift: true })).toEqual({ ids: ["c"], anchor: "c" });
  });

  it("select all takes exactly the current view; a narrower view drops what it hides", () => {
    const s = sample();
    const all = Object.values(s);
    const p3gmail = inboxShown(all, view({ statuses: [], priorities: ["P3"], sources: ["gmail"] }));
    const sel = selectAll(ids(p3gmail));
    expect(sel.ids).toEqual([s.snoozed.id]);
    const wide = selectAll(ids(inboxShown(all, view())));
    const narrowed = pruneSelection(wide, ids(inboxShown(all, view({ priorities: ["P1"] }))));
    expect(narrowed.ids.sort()).toEqual(ids([s.quote, s.monitor]).sort());
    expect(pruneSelection(narrowed, ids(all))).toBe(narrowed); // unchanged: same object
  });
});

describe("bulk actions", () => {
  it("counts only the items an action would change", () => {
    const s = sample();
    const all = Object.values(s);
    expect(ids(affected(all, { kind: "done" }))).toEqual(ids([s.urgentMail, s.quote, s.monitor, s.job, s.snoozed]));
    expect(ids(affected(all, { kind: "reopen" }))).toEqual(ids([s.snoozed, s.done, s.responded]));
    expect(ids(affected(all, { kind: "priority", priority: "P3" }))).not.toContain(s.job.id);
    expect(ids(affected(all, { kind: "snooze", until: s.snoozed.snoozeUntil! }))).not.toContain(s.snoozed.id);
  });

  it("splits a large selection into batches the hub takes", () => {
    const many = Array.from({ length: 1201 }, (_, i) => `inb_${i}`);
    expect(batches(many).map((b) => b.length)).toEqual([500, 500, 201]);
    expect(batches(["x"])).toEqual([["x"]]);
  });

  it("snoozes for an hour, until tomorrow 9:00, or until next Monday 9:00 local time", () => {
    const wed = new Date(2026, 10, 18, 14, 30).getTime(); // a Wednesday afternoon, device time
    expect(snoozeUntil("hour", wed)).toBe(wed + 3_600_000);
    expect(new Date(snoozeUntil("tomorrow", wed))).toEqual(new Date(2026, 10, 19, 9, 0));
    expect(new Date(snoozeUntil("nextWeek", wed))).toEqual(new Date(2026, 10, 23, 9, 0));
    const mon = new Date(2026, 10, 23, 8, 0).getTime();
    expect(new Date(snoozeUntil("nextWeek", mon))).toEqual(new Date(2026, 10, 30, 9, 0)); // a week on, not later today
  });

  it("words the undo toast", () => {
    expect(bulkLabel({ kind: "done" }, 1)).toBe("Marked 1 item done");
    expect(bulkLabel({ kind: "priority", priority: "P3" }, 4)).toBe("Moved 4 items to P3");
  });
});
