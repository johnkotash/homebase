import { afterEach, describe, expect, it } from "vitest";
import { newId } from "@homebase/protocol";
import type { HubApp } from "../../../apps/server/src/app";
import { bootHub, connectDevice, waitFor } from "../../../apps/connector/test/harness";
import type { SyncClient } from "../src";

let app: HubApp | null = null;
const clients: Array<{ client: SyncClient }> = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.client.stop();
  await app?.close();
  app = null;
});

describe("inbox bulk actions across devices", () => {
  it("a bulk done shows at once on the phone, reaches the desktop, and undo puts every item back on both", async () => {
    app = await bootHub({ seed: { demo: true } });
    const phone = await connectDevice(app, "Phone");
    const desktop = await connectDevice(app, "Desktop");
    clients.push(phone, desktop);
    const open = Object.values(phone.state().entities.inbox_items).filter((i) => i.status !== "done" && i.status !== "responded").slice(0, 3);
    expect(open.length).toBe(3);
    const before = Object.fromEntries(open.map((i) => [i.id, i.status]));
    const batchId = newId("ibx");
    const sent = phone.client.mutate("inbox.bulk", { batchId, itemIds: open.map((i) => i.id), action: { kind: "done" } });
    // Optimistic: done on the phone before the hub answers.
    for (const i of open) expect(phone.state().entities.inbox_items[i.id].status).toBe("done");
    expect((await sent).ok).toBe(true);
    await waitFor(() => open.every((i) => desktop.state().entities.inbox_items[i.id]?.status === "done"), "batch on desktop");

    expect((await desktop.client.mutate("inbox.undo", { batchId })).ok).toBe(true);
    await waitFor(() => open.every((i) => phone.state().entities.inbox_items[i.id]?.status === before[i.id]), "undo on phone");
  });
});
