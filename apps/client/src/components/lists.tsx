import { router } from "expo-router";
import React, { useEffect, useMemo, useState } from "react";
import { FlatList, Platform, Pressable, ScrollView, StyleSheet, TextInput, View, type GestureResponderEvent } from "react-native";
import { isLiveRun, type Agent, type Approval, type InboxBulkAction, type InboxItem, type Run } from "@homebase/protocol";
import { ago, senderName } from "../format";
import {
  INBOX_SORTS, INBOX_STATUSES, PRIORITIES, SNOOZE_PRESETS, SOURCE_GROUPS, affected, clickSelect, inboxCounts, inboxShown, isCustomView,
  pruneSelection, selectAll, selectedInOrder, snoozeUntil, toggleIn,
} from "../inboxView";
import { resetInboxView, runBulk, setInboxView, setSelection, startSelecting, stopSelecting, useInboxUi } from "../inboxStore";
import { Header } from "../layout/Shell";
import { useList, useMap, useNow, useSync } from "../sync/hooks";
import { showToast } from "../sync/session";
import { color, priorityColor, radius, space } from "../theme";
import { AgentAvatar, ConfirmDialog, PriorityChip, RiskBadge, RunStatusChip, SlaCountdown, SourceIcon } from "./bits";
import { ChipRow } from "./ChipRow";
import { Btn, Chip, Empty, Icon, IconBtn, Row, T, Tag } from "./ui";

const pane = { flex: 1, backgroundColor: color.bg } as const;
const padH = { paddingHorizontal: space.lg } as const;

// ---------------------------------------------------------------- inbox
/** Shift and Ctrl/Cmd on a click (web and desktop); a phone tap has neither. */
function clickMods(e?: GestureResponderEvent): { shift: boolean; toggle: boolean } {
  const n: any = (e as any)?.nativeEvent ?? e ?? {};
  return { shift: !!n.shiftKey, toggle: !!(n.ctrlKey || n.metaKey) };
}

export function InboxRow({ item, now, selected, compact, check, checked, onCheck, onPress, onLongPress }: {
  item: InboxItem; now: number; selected?: boolean; compact?: boolean;
  /** Show a checkbox (desktop and web always; a phone in select mode). */
  check?: boolean; checked?: boolean; onCheck?: (e: GestureResponderEvent) => void;
  /** Replaces opening the item: the inbox list decides between opening and selecting. */
  onPress?: (e: GestureResponderEvent) => void; onLongPress?: () => void;
}) {
  const closed = item.status === "done" || item.status === "responded";
  const open = () => router.navigate(`/inbox/${item.id}` as any);
  return (
    <Row selected={selected || checked} onPress={onPress ?? open} onLongPress={onLongPress} delayLongPress={350}
      accessibilityLabel={`${item.priority} ${item.title}${check ? (checked ? ", selected" : ", not selected") : ""}`}
      style={compact ? { paddingHorizontal: space.md } : undefined}>
      <View style={st.rowH}>
        {check ? (
          <Pressable onPress={onCheck ?? onPress} hitSlop={8} accessibilityRole="checkbox" accessibilityState={{ checked: !!checked }} accessibilityLabel={`Select ${item.title}`}
            style={st.check} testID="inbox-check">
            <Icon name={checked ? "check-square" : "square"} size={20} tone={checked ? color.accent : color.textMuted} />
          </Pressable>
        ) : null}
        <SourceIcon source={item.source} />
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <T v="heading" numberOfLines={2} style={[{ fontSize: 15 }, closed && { color: color.textDim }]}>{item.title}</T>
          <T v="small" numberOfLines={1}>
            {[senderName(item.sender), item.clientLabel].filter(Boolean).join(" · ")}
          </T>
          <View style={[st.rowH, { gap: 6, marginTop: 3 }]}>
            <PriorityChip priority={item.priority} />
            <SlaCountdown item={item} now={now} />
            {item.status === "snoozed" ? <Tag label="SNOOZED" icon="moon" /> : null}
            {item.status === "in_progress" ? <Tag label="IN PROGRESS" tone={color.p2} /> : null}
            {item.linkedThreadId ? <Tag label="WITH AGENT" tone={color.accent} icon="cpu" /> : null}
          </View>
        </View>
        <T v="small" muted style={{ fontSize: 12 }}>{ago(item.receivedAt, now)}</T>
      </View>
    </Row>
  );
}

/** What the select bar has opened: the snooze times or the priorities. */
type BulkMenu = "snooze" | "priority" | null;

/**
 * The inbox: combinable filters (status, priority, source, search), four sorts, and bulk actions. The view is per
 * device and kept across restarts (inboxStore.ts). Select mode: long-press a row on a phone; on desktop and the web,
 * tick a checkbox or Ctrl/Cmd-click, and Shift-click for a range. Every bulk action is one hub mutation with an Undo toast.
 */
export function InboxList({ selectedId }: { selectedId?: string }) {
  const items = useList("inbox_items");
  const now = useNow();
  const { view, selecting, selection } = useInboxUi();
  const [tools, setTools] = useState(false);
  const [menu, setMenu] = useState<BulkMenu>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const pointer = Platform.OS === "web"; // desktop (Electron) and the web: the checkboxes are always there
  const counts = useMemo(() => inboxCounts(items, view), [items, view]);
  const shown = useMemo(() => inboxShown(items, view), [items, view]);
  const order = useMemo(() => shown.map((i) => i.id), [shown]);
  const clearable = useMemo(() => affected(shown, { kind: "done" }), [shown]);

  // A selection only ever holds what the view shows: a filter change, or an item closing elsewhere, drops it.
  useEffect(() => {
    const next = pruneSelection(selection, order);
    if (next !== selection) useInboxUi.setState({ selection: next });
  }, [order, selection]);
  useEffect(() => {
    if (!selecting) setMenu(null);
  }, [selecting]);

  const picked = useMemo(() => {
    const byId = new Map(shown.map((i) => [i.id, i]));
    return selectedInOrder(selection, order).map((id) => byId.get(id)).filter((i): i is InboxItem => !!i);
  }, [selection, order, shown]);

  const act = (action: InboxBulkAction, list: InboxItem[]) => {
    const ids = affected(list, action).map((i) => i.id);
    setMenu(null);
    if (!ids.length) return showToast("Nothing to change", "Every selected item is already like that.");
    runBulk(action, ids);
  };
  const press = (item: InboxItem) => (e: GestureResponderEvent) => {
    const m = clickMods(e);
    if (selecting || m.shift || m.toggle) setSelection(clickSelect(selection, item.id, order, { shift: m.shift }));
    else router.navigate(`/inbox/${item.id}` as any);
  };
  const tick = (item: InboxItem) => (e: GestureResponderEvent) => setSelection(clickSelect(selection, item.id, order, { shift: clickMods(e).shift }));

  const custom = isCustomView(view);
  const more = tools || view.sources.length > 0 || view.sort !== "urgency";
  const sortLabel = INBOX_SORTS.find((s) => s.value === view.sort)?.label.toLowerCase() ?? "";
  const allPicked = order.length > 0 && selection.ids.length === order.length;
  const plural = (n: number) => `${n} item${n === 1 ? "" : "s"}`;

  return (
    <View style={pane}>
      <View style={padH}>
        <Header title="Inbox" large subtitle={`${plural(shown.length)} · ${view.query ? "best match first" : `by ${sortLabel}`}`} />
        <View style={st.search}>
          <Icon name="search" size={16} tone={color.textMuted} />
          <TextInput value={view.query} onChangeText={(q) => setInboxView({ query: q })} placeholder="Search title, sender and snippet" placeholderTextColor={color.textMuted}
            style={st.searchInput} accessibilityLabel="Search the inbox" autoCapitalize="none" autoCorrect={false} returnKeyType="search" testID="inbox-search" />
          {view.query ? <IconBtn icon="x" label="Clear search" size={16} onPress={() => setInboxView({ query: "" })} style={st.inBox} /> : null}
          <IconBtn icon="sliders" label="Source and sort" size={17} active={more} onPress={() => setTools(!tools)} style={st.inBox} />
        </View>
      </View>
      <View>
        <ChipRow contentContainerStyle={st.chips} testID="inbox-filters">
          {INBOX_STATUSES.map((s) => (
            <Chip key={s.value} label={s.label} count={counts.statuses[s.value]} selected={view.statuses.includes(s.value)}
              onPress={() => setInboxView({ statuses: toggleIn(view.statuses, s.value) })} />
          ))}
          <View style={st.chipSep} />
          {PRIORITIES.map((p) => (
            <Chip key={p} label={p} count={counts.priorities[p]} selected={view.priorities.includes(p)} tone={priorityColor[p]}
              onPress={() => setInboxView({ priorities: toggleIn(view.priorities, p) })} />
          ))}
        </ChipRow>
      </View>
      {more ? (
        <View style={st.tools}>
          <View style={st.toolRow}>
            <T v="micro" style={st.toolLabel}>Source</T>
            <ChipRow style={{ flex: 1, minWidth: 0 }} contentContainerStyle={{ gap: 6 }}>
              {SOURCE_GROUPS.map((g) => (
                <Chip key={g.value} label={g.label} count={counts.sources[g.value]} selected={view.sources.includes(g.value)}
                  onPress={() => setInboxView({ sources: toggleIn(view.sources, g.value) })} />
              ))}
            </ChipRow>
          </View>
          <View style={st.toolRow}>
            <T v="micro" style={st.toolLabel}>Sort</T>
            <ChipRow style={{ flex: 1, minWidth: 0 }} contentContainerStyle={{ gap: 6 }}>
              {INBOX_SORTS.map((s) => <Chip key={s.value} label={s.label} selected={view.sort === s.value} onPress={() => setInboxView({ sort: s.value })} />)}
            </ChipRow>
          </View>
          {custom ? <Btn small kind="ghost" icon="rotate-ccw" label="Reset filters and sort" onPress={resetInboxView} style={{ alignSelf: "flex-start" }} /> : null}
        </View>
      ) : null}

      {selecting ? (
        <View style={st.bulk} testID="inbox-bulk-bar">
          <View style={st.bulkHead}>
            <IconBtn icon="x" label="Stop selecting" size={18} onPress={stopSelecting} />
            <T v="heading" style={{ flex: 1, fontSize: 15 }}>{selection.ids.length} selected</T>
            <Btn small kind="ghost" label={allPicked ? "Select none" : `Select all ${order.length}`} disabled={!order.length}
              onPress={() => setSelection(allPicked ? { ids: [], anchor: null } : selectAll(order))} testID="inbox-select-all" />
          </View>
          <ChipRow contentContainerStyle={{ gap: 6 }}>
            <Btn small icon="check" label="Done" disabled={!picked.length} onPress={() => act({ kind: "done" }, picked)} testID="bulk-done" />
            <Btn small icon="moon" label="Snooze" kind={menu === "snooze" ? "primary" : "secondary"} disabled={!picked.length} onPress={() => setMenu(menu === "snooze" ? null : "snooze")} testID="bulk-snooze" />
            <Btn small icon="flag" label="Priority" kind={menu === "priority" ? "primary" : "secondary"} disabled={!picked.length} onPress={() => setMenu(menu === "priority" ? null : "priority")} testID="bulk-priority" />
            <Btn small icon="rotate-ccw" label="Reopen" disabled={!picked.length} onPress={() => act({ kind: "reopen" }, picked)} testID="bulk-reopen" />
          </ChipRow>
          {menu === "snooze" ? (
            <ChipRow contentContainerStyle={{ gap: 6 }}>
              {SNOOZE_PRESETS.map((p) => <Chip key={p.value} label={p.label} icon="moon" onPress={() => act({ kind: "snooze", until: snoozeUntil(p.value, Date.now()) }, picked)} />)}
            </ChipRow>
          ) : menu === "priority" ? (
            <ChipRow contentContainerStyle={{ gap: 6 }}>
              {PRIORITIES.map((p) => <Chip key={p} label={`Move to ${p}`} tone={priorityColor[p]} onPress={() => act({ kind: "priority", priority: p }, picked)} />)}
            </ChipRow>
          ) : null}
        </View>
      ) : shown.length ? (
        <View style={[st.viewBar, padH]}>
          <T v="small" muted style={{ flex: 1, fontSize: 12 }} numberOfLines={1}>{pointer ? "Ctrl-click to select, Shift-click for a range" : "Long-press to select"}</T>
          <Btn small kind="ghost" icon="check-square" label="Select" onPress={() => startSelecting()} testID="inbox-select" />
          {clearable.length ? <Btn small kind="ghost" icon="check" label={`Clear all ${clearable.length}`} onPress={() => setConfirmClear(true)} testID="inbox-clear-all" /> : null}
        </View>
      ) : null}

      <FlatList
        data={shown}
        keyExtractor={(i) => i.id}
        extraData={selection}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => (
          <InboxRow item={item} now={now} selected={item.id === selectedId} check={pointer || selecting} checked={selection.ids.includes(item.id)}
            onCheck={tick(item)} onPress={press(item)} onLongPress={selecting ? undefined : () => startSelecting(item.id)} />
        )}
        contentContainerStyle={{ paddingHorizontal: space.sm, paddingBottom: space.xxl, flexGrow: 1 }}
        ListEmptyComponent={
          view.query ? <Empty icon="search" title={`Nothing matches “${view.query}”`} body="Searched titles, senders and snippets in this view." />
          : custom ? <Empty icon="filter" title="Nothing in this view" body="Change the filters to see the rest."><Btn small label="Reset filters and sort" icon="rotate-ccw" onPress={resetInboxView} /></Empty>
          : <Empty icon="inbox" title="Inbox zero" body="New items arrive here live, already triaged and on an SLA clock." />
        }
      />
      <ConfirmDialog visible={confirmClear} tone={color.accent}
        title={`Clear ${plural(clearable.length)}?`}
        body={`Marks the ${plural(clearable.length)} still open in this view done. Items hidden by the filters or the search are not touched. You can undo it right after.`}
        confirmLabel={`Mark ${clearable.length} done`}
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => {
          setConfirmClear(false);
          act({ kind: "done" }, clearable);
        }} />
    </View>
  );
}

// The session list (what used to be the thread list here) is in ./sessions.tsx.

// ---------------------------------------------------------------- agents
export function RunRow({ run, now, agentName, selected }: { run: Run; now: number; agentName?: string; selected?: boolean }) {
  return (
    <Row selected={selected} onPress={() => router.navigate(`/runs/${run.id}` as any)} style={{ minHeight: 56 }} accessibilityLabel={`Run ${run.prompt}`}>
      <View style={[st.rowH, { alignItems: "center" }]}>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <T numberOfLines={1} style={{ fontSize: 14 }}>{run.prompt}</T>
          <View style={[st.rowH, { gap: 6 }]}>
            <RunStatusChip status={run.status} />
            {agentName ? <T v="small" muted style={{ fontSize: 12 }}>{agentName}</T> : null}
          </View>
        </View>
        <T v="small" muted style={{ fontSize: 12 }}>{ago(run.createdAt, now)}</T>
      </View>
    </Row>
  );
}

export function AgentList({ selectedId }: { selectedId?: string }) {
  const agents = useList("agents");
  const connectors = useMap("connectors");
  const runs = useList("runs");
  const now = useNow();
  const groups = useMemo(() => {
    const m = new Map<string, Agent[]>();
    for (const a of agents) {
      const k = a.connectorId ?? "";
      m.set(k, [...(m.get(k) ?? []), a]);
    }
    return [...m.entries()].map(([id, list]) => ({ id, connector: connectors[id], list: list.sort((a, b) => a.name.localeCompare(b.name)) }));
  }, [agents, connectors]);
  const recent = useMemo(() => [...runs].sort((a, b) => b.createdAt - a.createdAt).slice(0, 12), [runs]);
  const agentById = useMap("agents");
  return (
    <ScrollView style={pane} contentContainerStyle={{ paddingBottom: space.xxl }}>
      <View style={padH}><Header title="Agents" subtitle={`${agents.filter((a) => a.status === "online").length} of ${agents.length} online`} large /></View>
      {groups.length === 0 ? <Empty icon="cpu" title="No agents yet" body="Start a connector (npm run dev:connector) and its agents appear here." /> : null}
      {groups.map((g) => (
        <View key={g.id} style={{ marginBottom: space.md }}>
          <View style={[st.groupHead, padH]}>
            <Icon name="server" size={14} tone={g.connector?.status === "online" ? color.ok : color.textMuted} />
            <T v="micro" tone={color.textDim}>{g.connector?.name ?? "Waiting for a connector"}</T>
            <Tag label={g.connector?.status === "online" ? "ONLINE" : "OFFLINE"} tone={g.connector?.status === "online" ? color.ok : color.textMuted} />
          </View>
          <View style={{ paddingHorizontal: space.sm }}>
            {g.list.map((a) => {
              const live = runs.filter((r) => r.agentId === a.id && isLiveRun(r.status)).length;
              return (
                <Row key={a.id} selected={a.id === selectedId} onPress={() => router.navigate(`/agents/${a.id}` as any)} accessibilityLabel={`Agent ${a.name}`}>
                  <View style={st.rowH}>
                    <AgentAvatar name={a.name} online={a.status === "online"} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <T v="heading" style={{ fontSize: 15 }}>{a.name}</T>
                      <T v="small" numberOfLines={2}>{a.description}</T>
                      {a.statusNote ? <T v="small" tone={color.warn} accessibilityLabel={`Agent status: ${a.statusNote}`}>{a.statusNote}</T> : null}
                    </View>
                    {live ? <Tag label={`${live} LIVE`} tone={color.accent} icon="zap" /> : <Icon name="chevron-right" tone={color.textMuted} />}
                  </View>
                </Row>
              );
            })}
          </View>
        </View>
      ))}
      <View style={[st.groupHead, padH, { marginTop: space.md }]}><T v="micro">Recent runs</T></View>
      <View style={{ paddingHorizontal: space.sm }}>
        {recent.length === 0 ? <T v="small" muted style={{ padding: space.md }}>No runs yet.</T> : null}
        {recent.map((r) => <RunRow key={r.id} run={r} now={now} agentName={agentById[r.agentId]?.name} />)}
      </View>
    </ScrollView>
  );
}

// ---------------------------------------------------------------- approvals
export function ApprovalRow({ a, now, selected }: { a: Approval; now: number; selected?: boolean }) {
  const agent = useSync((s) => (a.agentId ? s.entities.agents[a.agentId] : undefined));
  const pending = a.status === "pending";
  const tone = a.status === "approved" ? color.ok : a.status === "denied" ? color.danger : color.textMuted;
  return (
    <Row selected={selected} onPress={() => router.navigate(`/approvals/${a.id}` as any)} accessibilityLabel={`Approval ${a.title}, ${a.status}`}>
      <View style={st.rowH}>
        <View style={[st.scratch, pending && { backgroundColor: "rgba(255,178,36,0.12)" }]}>
          <Icon name={a.kind === "question" ? "help-circle" : a.kind === "plan" ? "map" : "shield"} size={18} tone={pending ? color.p1 : color.textMuted} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <T v="heading" numberOfLines={1} style={{ fontSize: 15 }}>{a.title}</T>
          <T v="small" numberOfLines={1}>{agent?.name ?? "Agent"}{a.summary ? ` · ${a.summary}` : ""}</T>
          <View style={[st.rowH, { gap: 6, marginTop: 3 }]}>
            <RiskBadge risk={a.risk} />
            {pending ? null : <Tag label={a.status.toUpperCase()} tone={tone} />}
          </View>
        </View>
        <T v="small" muted style={{ fontSize: 12 }}>{ago(a.decidedAt ?? a.requestedAt, now)}</T>
      </View>
    </Row>
  );
}

export function ApprovalsList({ selectedId }: { selectedId?: string }) {
  const approvals = useList("approvals");
  const now = useNow();
  const pending = approvals.filter((a) => a.status === "pending").sort((a, b) => a.requestedAt - b.requestedAt);
  const history = approvals.filter((a) => a.status !== "pending").sort((a, b) => (b.decidedAt ?? b.requestedAt) - (a.decidedAt ?? a.requestedAt));
  return (
    <ScrollView style={pane} contentContainerStyle={{ paddingBottom: space.xxl, flexGrow: 1 }}>
      <View style={padH}><Header title="Approvals" subtitle="Agents wait here until you decide" back="/" /></View>
      <View style={[st.groupHead, padH]}><T v="micro" tone={pending.length ? color.p1 : undefined}>Pending</T><T v="micro" tone={color.textDim}>{pending.length}</T></View>
      <View style={{ paddingHorizontal: space.sm }}>
        {pending.length === 0 ? <T v="small" muted style={{ padding: space.md }}>Nothing is waiting on you.</T> : null}
        {pending.map((a) => <ApprovalRow key={a.id} a={a} now={now} selected={a.id === selectedId} />)}
      </View>
      <View style={[st.groupHead, padH, { marginTop: space.lg }]}><T v="micro">History</T><T v="micro" tone={color.textDim}>{history.length}</T></View>
      <View style={{ paddingHorizontal: space.sm }}>
        {history.map((a) => <ApprovalRow key={a.id} a={a} now={now} selected={a.id === selectedId} />)}
      </View>
    </ScrollView>
  );
}

export function Placeholder({ icon, title, body }: { icon: React.ComponentProps<typeof Empty>["icon"]; title: string; body?: string }) {
  return <View style={[pane, { justifyContent: "center" }]}><Empty icon={icon} title={title} body={body} /></View>;
}

const st = StyleSheet.create({
  rowH: { flexDirection: "row", alignItems: "flex-start", gap: space.md },
  chips: { paddingHorizontal: space.lg, gap: space.sm, paddingBottom: space.md, paddingTop: space.md },
  chipSep: { width: 1, alignSelf: "stretch", marginVertical: 6, backgroundColor: color.border },
  check: { width: 24, height: 36, alignItems: "center", justifyContent: "center", marginRight: -4 },
  inBox: { width: 34, height: 34 },
  tools: { paddingHorizontal: space.lg, paddingBottom: space.md, gap: space.sm },
  toolRow: { flexDirection: "row", alignItems: "center", gap: space.sm },
  toolLabel: { width: 52 },
  viewBar: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingBottom: space.sm },
  bulk: {
    marginHorizontal: space.md, marginBottom: space.sm, padding: space.sm, gap: space.sm, borderRadius: radius.md, borderWidth: 1,
    borderColor: color.borderStrong, backgroundColor: color.surface,
  },
  bulkHead: { flexDirection: "row", alignItems: "center", gap: space.sm },
  scratch: { width: 40, height: 40, borderRadius: 13, backgroundColor: color.surface2, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: color.border },
  groupHead: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingVertical: space.sm },
  search: {
    flexDirection: "row", alignItems: "center", gap: space.sm, backgroundColor: color.surface, borderRadius: radius.md, borderWidth: 1, borderColor: color.border,
    paddingLeft: space.md, paddingRight: 6, height: 46,
  },
  searchInput: { flex: 1, minWidth: 0, color: color.text, fontSize: 15, height: 44, outlineStyle: "none" } as any,
});
