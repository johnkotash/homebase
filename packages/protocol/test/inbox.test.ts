import { describe, expect, it } from "vitest";
import { MAX_INBOX_BATCH, MUTATIONS, newId } from "../src";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `inb_${i}`);

describe("inbox.bulk", () => {
  const bulk = MUTATIONS["inbox.bulk"];
  it("takes each action with its own arguments", () => {
    const base = { batchId: newId("ibx"), itemIds: ids(3) };
    expect(bulk.safeParse({ ...base, action: { kind: "done" } }).success).toBe(true);
    expect(bulk.safeParse({ ...base, action: { kind: "reopen" } }).success).toBe(true);
    expect(bulk.safeParse({ ...base, action: { kind: "snooze", until: Date.UTC(2026, 10, 19) } }).success).toBe(true);
    expect(bulk.safeParse({ ...base, action: { kind: "priority", priority: "P3" } }).success).toBe(true);
    expect(bulk.safeParse({ ...base, action: { kind: "snooze" } }).success).toBe(false); // no time
    expect(bulk.safeParse({ ...base, action: { kind: "priority", priority: "P9" } }).success).toBe(false);
    expect(bulk.safeParse({ ...base, action: { kind: "delete" } }).success).toBe(false);
  });

  it("needs at least one item, at most the batch limit, and no repeats", () => {
    const action = { kind: "done" };
    expect(bulk.safeParse({ batchId: "ibx_1", itemIds: [], action }).success).toBe(false);
    expect(bulk.safeParse({ batchId: "ibx_1", itemIds: ids(MAX_INBOX_BATCH), action }).success).toBe(true);
    expect(bulk.safeParse({ batchId: "ibx_1", itemIds: ids(MAX_INBOX_BATCH + 1), action }).success).toBe(false);
    expect(bulk.safeParse({ batchId: "ibx_1", itemIds: ["inb_1", "inb_1"], action }).success).toBe(false);
    expect(bulk.safeParse({ itemIds: ids(1), action }).success).toBe(false); // no batch id
  });
});

describe("inbox.undo", () => {
  it("names the batch", () => {
    expect(MUTATIONS["inbox.undo"].safeParse({ batchId: newId("ibx") }).success).toBe(true);
    expect(MUTATIONS["inbox.undo"].safeParse({ batchId: "" }).success).toBe(false);
    expect(MUTATIONS["inbox.undo"].safeParse({}).success).toBe(false);
  });
});
