import type { InboxBulkAction, InboxItem, InboxStatus, MutationArgs, Priority } from "@homebase/protocol";
import { MutationError, type Tx } from "./WorkspaceHub";
import { slaStateAt } from "./sla";

const CLOSED: InboxStatus[] = ["responded", "done"];
const isClosed = (s: InboxStatus) => CLOSED.includes(s);

export interface InboxChange { status?: InboxStatus; priority?: Priority; snoozeUntil?: number | null }

/**
 * The item after a status, priority or snooze change, not yet written. Shared by `inbox.update` and `inbox.bulk`
 * so one item and a batch of them move the same way: closing stops the SLA clock (a deadline that already passed
 * stays breached), opening or snoozing a closed item starts it again where the calendar says it is, and snoozing
 * never pauses it.
 */
export function inboxChange(tx: Tx, item: InboxItem, a: InboxChange): InboxItem {
  const next: InboxItem = { ...item, updatedAt: tx.now };
  if (a.priority && a.priority !== item.priority) {
    next.priority = a.priority;
    next.triageReason = `You changed this from ${item.priority} to ${a.priority}`;
  }
  if (a.status && a.status !== item.status) {
    next.status = a.status;
    if (isClosed(a.status)) {
      next.respondedAt = item.respondedAt ?? tx.now;
      if (item.slaState === "running" || item.slaState === "warning") {
        next.slaState = item.slaDueAt != null && tx.now > item.slaDueAt ? "breached" : "met";
      }
      next.snoozeUntil = null;
    } else {
      if (a.status === "snoozed" && a.snoozeUntil == null) throw new MutationError("invalid_args", "snoozeUntil is required to snooze");
      if (a.status !== "snoozed") next.snoozeUntil = null;
      if (isClosed(item.status)) {
        // Re-opened: the clock picks up where the calendar says it should be.
        next.respondedAt = null;
        next.slaState = slaStateAt(tx.now, item.slaDueAt, item.slaWarnAt);
      }
    }
  }
  if (a.snoozeUntil !== undefined && next.status === "snoozed") next.snoozeUntil = a.snoozeUntil;
  return next;
}

/** What a bulk action asks of one item; null when the item is already there (it is left alone). */
function changeFor(action: InboxBulkAction, item: InboxItem): InboxChange | null {
  switch (action.kind) {
    case "done":
      return isClosed(item.status) ? null : { status: "done" };
    case "reopen":
      return isClosed(item.status) || item.status === "snoozed" ? { status: "triaged" } : null;
    case "snooze":
      return item.status === "snoozed" && item.snoozeUntil === action.until ? null : { status: "snoozed", snoozeUntil: action.until };
    case "priority":
      return item.priority === action.priority ? null : { priority: action.priority };
  }
}

/** What the batch changed on one item: the fields before, and the three it set (to tell whether it was changed again since). */
interface BatchEntry {
  id: string;
  before: Pick<InboxItem, "status" | "priority" | "snoozeUntil" | "respondedAt" | "slaState" | "triageReason">;
  after: Pick<InboxItem, "status" | "priority" | "snoozeUntil">;
}
interface BatchRecord { action: InboxBulkAction; requested: number; changed: number; missing: number; items: BatchEntry[] }

const batchRow = (tx: Tx, action: string, batchId: string) =>
  tx.hub.store.get<{ detail: string }>("SELECT detail FROM audit_log WHERE action = ? AND subject_type = 'inbox_batch' AND subject_id = ?", action, batchId);

/**
 * `inbox.bulk`: one action on many items in one transaction. Every changed item syncs to every device as usual;
 * the batch writes one audit entry that also holds each changed item's previous values, which `inbox.undo` restores.
 */
export function bulkInbox(tx: Tx, a: MutationArgs<"inbox.bulk">) {
  if (batchRow(tx, "inbox.bulk", a.batchId)) throw new MutationError("conflict", "That batch has already been applied");
  const items: BatchEntry[] = [];
  let missing = 0;
  for (const id of a.itemIds) {
    const item = tx.get("inbox_items", id);
    if (!item) {
      missing++; // gone from the hub (or never synced): nothing to do
      continue;
    }
    const change = changeFor(a.action, item);
    if (!change) continue;
    const next = tx.upsert("inbox_items", inboxChange(tx, item, change));
    items.push({
      id,
      before: { status: item.status, priority: item.priority, snoozeUntil: item.snoozeUntil, respondedAt: item.respondedAt, slaState: item.slaState, triageReason: item.triageReason },
      after: { status: next.status, priority: next.priority, snoozeUntil: next.snoozeUntil },
    });
  }
  const record: BatchRecord = { action: a.action, requested: a.itemIds.length, changed: items.length, missing, items };
  tx.audit("inbox.bulk", "inbox_batch", a.batchId, record as unknown as Record<string, unknown>);
}

/**
 * `inbox.undo`: puts every item of a batch back as it was. An item that was changed again after the batch (its status,
 * priority or snooze no longer what the batch set) keeps the newer change. An item going back to an open status gets
 * its SLA state from the calendar now; one going back to closed gets its old state. A second undo does nothing.
 */
export function undoInboxBatch(tx: Tx, a: MutationArgs<"inbox.undo">) {
  const row = batchRow(tx, "inbox.bulk", a.batchId);
  if (!row) throw new MutationError("not_found", "That batch is not known to the hub");
  if (batchRow(tx, "inbox.undo", a.batchId)) return;
  const record = JSON.parse(row.detail) as BatchRecord;
  let restored = 0;
  let kept = 0;
  let missing = 0;
  for (const e of record.items) {
    const item = tx.get("inbox_items", e.id);
    if (!item) {
      missing++;
      continue;
    }
    if (item.status !== e.after.status || item.priority !== e.after.priority || item.snoozeUntil !== e.after.snoozeUntil) {
      kept++;
      continue;
    }
    const b = e.before;
    tx.upsert("inbox_items", {
      ...item, status: b.status, priority: b.priority, snoozeUntil: b.snoozeUntil, respondedAt: b.respondedAt, triageReason: b.triageReason,
      slaState: isClosed(b.status) ? b.slaState : slaStateAt(tx.now, item.slaDueAt, item.slaWarnAt), updatedAt: tx.now,
    });
    restored++;
  }
  tx.audit("inbox.undo", "inbox_batch", a.batchId, { action: record.action, restored, kept, missing });
}
