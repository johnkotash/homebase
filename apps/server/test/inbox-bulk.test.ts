import { describe, expect, it } from "vitest";
import { MAX_INBOX_BATCH, newId, type InboxItem } from "@homebase/protocol";
import { assertValid, connectDevice, makeHub, mid } from "./helpers";

const dev = (p: { id: string }) => ({ id: p.id, canApprove: true });

function setup(n = 3) {
  const s = makeHub({ demo: true });
  const d = connectDevice(s.hub, s.directory);
  const items: InboxItem[] = [];
  for (let i = 0; i < n; i++) {
    items.push(s.hub.ingest({ source: "gmail", externalId: `bulk-${i}`, title: `Question ${i}`, sender: `client${i}@example.com`, priority: "P2" }));
  }
  const row = (id: string) => s.store.get<{ status: string; priority: string; snooze_until: number | null; sla_state: string; responded_at: number | null; triage_reason: string }>(
    "SELECT status, priority, snooze_until, sla_state, responded_at, triage_reason FROM inbox_items WHERE id = ?", id)!;
  const audits = (action: string) => s.store.all<{ subject_id: string; actor_id: string; detail: string }>("SELECT subject_id, actor_id, detail FROM audit_log WHERE action = ?", action);
  return { ...s, d, items, row, audits, ids: items.map((i) => i.id) };
}

describe("inbox.bulk", () => {
  it("marks every item done in one mutation: one change batch to every device, one audit entry", () => {
    const s = setup(3);
    const other = connectDevice(s.hub, s.directory);
    s.d.frames.length = 0;
    other.frames.length = 0;
    const batchId = newId("ibx");
    expect(s.hub.mutate(dev(s.d), mid(), "inbox.bulk", { batchId, itemIds: s.ids, action: { kind: "done" } }).ok).toBe(true);
    for (const id of s.ids) expect(s.row(id)).toMatchObject({ status: "done", sla_state: "met", responded_at: s.clock.now });
    // The other device hears about all three in one frame.
    const frames = other.of("changes");
    expect(frames).toHaveLength(1);
    expect(frames[0].changes.map((c: any) => c.id).sort()).toEqual([...s.ids].sort());
    for (const c of frames[0].changes) assertValid("inbox_items", c.data);
    const audit = s.audits("inbox.bulk");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ subject_id: batchId, actor_id: s.d.id });
    expect(JSON.parse(audit[0].detail)).toMatchObject({ action: { kind: "done" }, requested: 3, changed: 3, missing: 0 });
  });

  it("leaves items that are already there alone and skips ids the hub does not have", () => {
    const s = setup(3);
    s.hub.mutate(dev(s.d), mid(), "inbox.update", { itemId: s.ids[0], status: "done" });
    const batchId = newId("ibx");
    expect(s.hub.mutate(dev(s.d), mid(), "inbox.bulk", { batchId, itemIds: [...s.ids, "inb_gone"], action: { kind: "done" } }).ok).toBe(true);
    expect(JSON.parse(s.audits("inbox.bulk")[0].detail)).toMatchObject({ requested: 4, changed: 2, missing: 1 });
  });

  it("snoozes, reprioritizes and reopens", () => {
    const s = setup(2);
    const until = s.clock.now + 60 * 60_000;
    s.hub.mutate(dev(s.d), mid(), "inbox.bulk", { batchId: newId("ibx"), itemIds: s.ids, action: { kind: "snooze", until } });
    expect(s.row(s.ids[0])).toMatchObject({ status: "snoozed", snooze_until: until });
    s.hub.mutate(dev(s.d), mid(), "inbox.bulk", { batchId: newId("ibx"), itemIds: s.ids, action: { kind: "priority", priority: "P3" } });
    expect(s.row(s.ids[1])).toMatchObject({ priority: "P3", triage_reason: "You changed this from P2 to P3", status: "snoozed" });
    s.hub.mutate(dev(s.d), mid(), "inbox.bulk", { batchId: newId("ibx"), itemIds: s.ids, action: { kind: "reopen" } });
    expect(s.row(s.ids[0])).toMatchObject({ status: "triaged", snooze_until: null, priority: "P3" });
  });

  it("refuses a batch id used before, and more than the batch limit", () => {
    const s = setup(1);
    const batchId = newId("ibx");
    expect(s.hub.mutate(dev(s.d), mid(), "inbox.bulk", { batchId, itemIds: s.ids, action: { kind: "done" } }).ok).toBe(true);
    const again = s.hub.mutate(dev(s.d), mid(), "inbox.bulk", { batchId, itemIds: s.ids, action: { kind: "reopen" } });
    expect(again).toMatchObject({ ok: false, error: { code: "conflict" } });
    const big = Array.from({ length: MAX_INBOX_BATCH + 1 }, (_, i) => `inb_${i}`);
    expect(s.hub.mutate(dev(s.d), mid(), "inbox.bulk", { batchId: newId("ibx"), itemIds: big, action: { kind: "done" } })).toMatchObject({ ok: false, error: { code: "invalid_args" } });
  });
});

describe("inbox.undo", () => {
  it("restores the status, priority, snooze and SLA state of every item in the batch", () => {
    const s = setup(3);
    const until = s.clock.now + 3 * 60 * 60_000;
    s.hub.mutate(dev(s.d), mid(), "inbox.update", { itemId: s.ids[1], status: "snoozed", snoozeUntil: until });
    s.hub.mutate(dev(s.d), mid(), "inbox.update", { itemId: s.ids[2], status: "in_progress", priority: "P1" });
    const before = s.ids.map(s.row);
    const batchId = newId("ibx");
    s.hub.mutate(dev(s.d), mid(), "inbox.bulk", { batchId, itemIds: s.ids, action: { kind: "done" } });
    expect(s.ids.map(s.row).every((r) => r.status === "done")).toBe(true);
    const other = connectDevice(s.hub, s.directory);
    other.frames.length = 0;
    s.clock.now += 60_000;
    expect(s.hub.mutate(dev(s.d), mid(), "inbox.undo", { batchId }).ok).toBe(true);
    expect(s.ids.map(s.row)).toEqual(before);
    expect(other.of("changes")[0].changes).toHaveLength(3);
    expect(JSON.parse(s.audits("inbox.undo")[0].detail)).toMatchObject({ restored: 3, kept: 0, missing: 0 });
  });

  it("restores priorities after a bulk priority change", () => {
    const s = setup(2);
    s.hub.mutate(dev(s.d), mid(), "inbox.update", { itemId: s.ids[0], priority: "P1" });
    const before = s.ids.map(s.row);
    const batchId = newId("ibx");
    s.hub.mutate(dev(s.d), mid(), "inbox.bulk", { batchId, itemIds: s.ids, action: { kind: "priority", priority: "P3" } });
    s.hub.mutate(dev(s.d), mid(), "inbox.undo", { batchId });
    expect(s.ids.map(s.row)).toEqual(before);
  });

  it("keeps a change made after the batch, and a second undo does nothing", () => {
    const s = setup(2);
    const batchId = newId("ibx");
    s.hub.mutate(dev(s.d), mid(), "inbox.bulk", { batchId, itemIds: s.ids, action: { kind: "done" } });
    s.hub.mutate(dev(s.d), mid(), "inbox.update", { itemId: s.ids[0], status: "in_progress" }); // someone reopened it meanwhile
    expect(s.hub.mutate(dev(s.d), mid(), "inbox.undo", { batchId }).ok).toBe(true);
    expect(s.row(s.ids[0]).status).toBe("in_progress");
    expect(s.row(s.ids[1]).status).toBe("new");
    expect(JSON.parse(s.audits("inbox.undo")[0].detail)).toMatchObject({ restored: 1, kept: 1 });
    s.hub.mutate(dev(s.d), mid(), "inbox.update", { itemId: s.ids[1], status: "done" });
    expect(s.hub.mutate(dev(s.d), mid(), "inbox.undo", { batchId }).ok).toBe(true);
    expect(s.row(s.ids[1]).status).toBe("done");
    expect(s.audits("inbox.undo")).toHaveLength(1);
  });

  it("refuses a batch the hub never saw", () => {
    const s = setup(1);
    expect(s.hub.mutate(dev(s.d), mid(), "inbox.undo", { batchId: newId("ibx") })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});
