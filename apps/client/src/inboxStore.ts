import { create } from "zustand";
import { newId, type InboxBulkAction } from "@homebase/protocol";
import { DEFAULT_INBOX_VIEW, EMPTY_SELECTION, batches, bulkLabel, parseInboxView, type InboxView, type Selection } from "./inboxView";
import { dismissToast, mutate, showToast } from "./sync/session";
import { cacheStorage } from "./sync/storage";

/**
 * The inbox's sort, filters and search, per device (like the Sessions tab's view in sessionView.ts), and kept
 * across restarts in the device's own storage. Never synced: the phone and the desktop each keep their own.
 * The selection lives here too, so it survives opening an item beside the list.
 */
const VIEW_KEY = "homebase.inboxView";

interface InboxUi {
  view: InboxView;
  /** Select mode: rows show checkboxes and a tap selects instead of opening. */
  selecting: boolean;
  selection: Selection;
}

export const useInboxUi = create<InboxUi>(() => ({ view: DEFAULT_INBOX_VIEW, selecting: false, selection: EMPTY_SELECTION }));

let touched = false;
void cacheStorage.getItem(VIEW_KEY).then((raw) => {
  // A choice made before storage answered wins over the stored one.
  if (raw && !touched) useInboxUi.setState({ view: parseInboxView(raw) });
}).catch(() => {});

export function setInboxView(patch: Partial<InboxView>) {
  touched = true;
  const view = { ...useInboxUi.getState().view, ...patch };
  useInboxUi.setState({ view });
  void cacheStorage.setItem(VIEW_KEY, JSON.stringify(view)).catch(() => {});
}

export const resetInboxView = () => setInboxView({ ...DEFAULT_INBOX_VIEW, query: useInboxUi.getState().view.query });

export function setSelection(selection: Selection) {
  useInboxUi.setState({ selection, selecting: true });
}

export function startSelecting(first?: string) {
  useInboxUi.setState({ selecting: true, selection: first ? { ids: [first], anchor: first } : EMPTY_SELECTION });
}

export function stopSelecting() {
  useInboxUi.setState({ selecting: false, selection: EMPTY_SELECTION });
}

/**
 * Runs one bulk action on these items: one `inbox.bulk` mutation per batch of at most MAX_INBOX_BATCH (almost
 * always just one), then a toast whose Undo sends `inbox.undo` for each batch. The hub restores every item from
 * what it recorded, so undo works from any device state and survives a reconnect.
 */
export function runBulk(action: InboxBulkAction, ids: string[]) {
  if (!ids.length) return;
  const sent = batches(ids).map((itemIds) => ({ batchId: newId("ibx"), itemIds }));
  stopSelecting();
  // Shown at once (the list already shows the change); offline, the batch and an undo queue in order. A refused
  // batch shows its own error toast (onMutationError), and its undo is then refused as unknown, changing nothing.
  const results = sent.map((b) => mutate("inbox.bulk", { ...b, action }));
  const toast = showToast(bulkLabel(action, ids.length), undefined, "ok", null, {
    label: "Undo",
    run: () => {
      for (const b of sent) void mutate("inbox.undo", { batchId: b.batchId });
    },
  });
  // If the hub refused every batch, nothing changed: take back the "done" toast and its Undo (the error toast stays).
  void Promise.all(results).then((rs) => {
    if (rs.every((r) => !r.ok)) dismissToast(toast);
  });
}
