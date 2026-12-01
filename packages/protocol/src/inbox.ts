import { z } from "zod";
import { Priority } from "./enums";

/**
 * The most inbox items one bulk mutation may touch. A larger selection is sent as several batches,
 * each one mutation with its own undo.
 */
export const MAX_INBOX_BATCH = 500;

/** What a bulk action does to every item in the batch. */
export const InboxBulkAction = z.discriminatedUnion("kind", [
  /** Close: status done, the SLA clock stops. */
  z.object({ kind: z.literal("done") }),
  /** Open again (status triaged): a closed or snoozed item goes back in the queue. */
  z.object({ kind: z.literal("reopen") }),
  /** Snooze until a time (ms). Snoozing never pauses the SLA clock. */
  z.object({ kind: z.literal("snooze"), until: z.number().int().positive() }),
  z.object({ kind: z.literal("priority"), priority: Priority }),
]);
export type InboxBulkAction = z.infer<typeof InboxBulkAction>;

/** Item ids for one batch: at least one, at most MAX_INBOX_BATCH, no repeats. */
export const InboxBatchIds = z.array(z.string().min(1).max(100)).min(1).max(MAX_INBOX_BATCH)
  .refine((ids) => new Set(ids).size === ids.length, { message: "Each item may appear once in a batch" });

/** A batch id the device makes up (newId("ibx")), so the batch can be undone by name. */
export const InboxBatchId = z.string().min(1).max(100);
