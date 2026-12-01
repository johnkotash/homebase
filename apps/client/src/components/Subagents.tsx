import React, { useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { isLiveRun, type Run } from "@homebase/protocol";
import { deriveSubagents, elapsed, subagentCounts, type Subagent, type SubagentStatus } from "../subagents";
import { useNow, useRunEvents } from "../sync/hooks";
import { color, radius, space, tint } from "../theme";
import { AnswerMarkdown } from "./NoteMarkdown";
import { RunTimeline } from "./RunTimeline";
import { Sheet } from "./Sheet";
import { Icon, IconBtn, T, type IconName } from "./ui";
import { ChipRow } from "./ChipRow";

/**
 * Sub-agents in a session: a strip under the header with how many there are and what each one is doing,
 * and, on a tap, one sub-agent's own timeline (a panel beside the chat on desktop, a sheet on a phone).
 */

const STATUS: Record<SubagentStatus, { icon: IconName; tone: string; label: string }> = {
  running: { icon: "loader", tone: color.accent, label: "running" },
  done: { icon: "check", tone: color.ok, label: "done" },
  failed: { icon: "x", tone: color.danger, label: "failed" },
  stopped: { icon: "slash", tone: color.textMuted, label: "stopped" },
};

/** The sub-agents of one run, live while it runs. */
export function useSubagents(run: Run | undefined): Subagent[] {
  const live = !!run && isLiveRun(run.status);
  const { events } = useRunEvents(run?.id, run?.status, { refetchEach: false });
  return useMemo(() => deriveSubagents(events, live), [events, live]);
}

export function SubagentStrip({ run, openId, onOpen }: { run: Run; openId?: string | null; onOpen: (id: string) => void }) {
  const list = useSubagents(run);
  const c = subagentCounts(list);
  const now = useNow(c.running ? 1000 : 60_000);
  if (!list.length) return null;
  const parts = [`${c.total} sub-agent${c.total === 1 ? "" : "s"}`, c.running ? `${c.running} running` : "", c.done ? `${c.done} done` : "", c.failed ? `${c.failed} stopped or failed` : ""].filter(Boolean);
  return (
    <View style={st.strip} testID="subagent-strip">
      <View style={st.stripHead}>
        <Icon name="git-branch" size={13} tone={c.running ? color.accent : color.textDim} />
        <T v="small" tone={color.textDim} style={{ fontSize: 12 }} testID="subagent-count">{parts.join(" · ")}</T>
      </View>
      <ChipRow contentContainerStyle={st.chips}>
        {list.map((s) => {
          const m = STATUS[s.status];
          const open = s.id === openId;
          return (
            <Pressable key={s.id} onPress={() => onOpen(s.id)} testID={`subagent-${s.id}`}
              accessibilityRole="button" accessibilityLabel={`Sub-agent ${s.title}, ${m.label}. Open its timeline`}
              style={({ hovered }: any) => [st.chip, open && st.chipOpen, hovered && !open && { backgroundColor: color.surface2 }]}>
              <View style={st.chipTop}>
                <Icon name={m.icon} size={12} tone={m.tone} />
                <T v="small" tone={color.text} numberOfLines={1} style={{ fontSize: 12.5, flexShrink: 1 }}>{s.title}</T>
                <T v="small" muted style={{ fontSize: 11 }}>{elapsed(s.startedAt, s.endedAt ?? now)}</T>
              </View>
              <T v="small" muted numberOfLines={1} style={{ fontSize: 11.5 }}>
                {s.status === "running" ? (s.current ? `Now: ${s.current}` : "Starting…") : `${s.steps} step${s.steps === 1 ? "" : "s"} · ${m.label}`}
              </T>
            </Pressable>
          );
        })}
      </ChipRow>
    </View>
  );
}

/** One sub-agent: what it was asked, every step it took, and its report. */
function SubagentBody({ s }: { s: Subagent }) {
  const now = useNow(s.status === "running" ? 1000 : 60_000);
  const m = STATUS[s.status];
  return (
    <View style={{ gap: space.md }}>
      <View style={st.metaRow}>
        <View style={[st.badge, { borderColor: tint(m.tone, 0.4) }]}>
          <Icon name={m.icon} size={12} tone={m.tone} />
          <T v="small" tone={m.tone} style={{ fontSize: 12 }}>{m.label}</T>
        </View>
        {s.type ? <T v="small" muted style={{ fontSize: 12 }}>{s.type}</T> : null}
        {s.model ? <T v="small" muted style={{ fontSize: 12 }}>· {s.model}</T> : null}
        <T v="small" muted style={{ fontSize: 12 }}>· {elapsed(s.startedAt, s.endedAt ?? now)} · {s.steps} step{s.steps === 1 ? "" : "s"}</T>
      </View>
      {s.prompt ? (
        <View style={{ gap: 4 }}>
          <T v="micro">Asked to</T>
          <View style={st.prompt}><T selectable v="small" tone={color.textDim}>{s.prompt}</T></View>
        </View>
      ) : null}
      <View style={{ gap: 4 }}>
        <T v="micro">Steps</T>
        {s.events.length ? <RunTimeline events={s.events} parent={s.id} />
          : <T v="small" muted>{s.status === "running" ? "Starting…" : "No steps were recorded."}</T>}
        {s.status === "running" ? (
          <View style={st.working}><View style={st.dot} /><T v="small" tone={color.accent}>{s.current ? `Working: ${s.current}` : "Working…"}</T></View>
        ) : null}
      </View>
      {s.report ? (
        <View style={{ gap: 4 }}>
          <T v="micro">Report</T>
          <View style={st.prompt}><AnswerMarkdown text={s.report} /></View>
        </View>
      ) : null}
    </View>
  );
}

/** Desktop: beside the chat. */
export function SubagentPanel({ run, id, onClose }: { run: Run; id: string; onClose: () => void }) {
  const s = useSubagents(run).find((x) => x.id === id);
  return (
    <View style={st.panel} testID="subagent-panel">
      <View style={st.panelHead}>
        <Icon name="git-branch" size={15} tone={color.textDim} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <T v="heading" numberOfLines={1} style={{ fontSize: 15 }}>{s?.title ?? "Sub-agent"}</T>
          <T v="small" muted numberOfLines={1} style={{ fontSize: 12 }}>Sub-agent of this session's run</T>
        </View>
        <IconBtn icon="x" label="Close the sub-agent" onPress={onClose} />
      </View>
      <ScrollView contentContainerStyle={{ padding: space.lg }}>
        {s ? <SubagentBody s={s} /> : <T v="small" muted>Loading…</T>}
      </ScrollView>
    </View>
  );
}

/** Phone: a sheet. */
export function SubagentSheet({ run, id, onClose }: { run: Run; id: string | null; onClose: () => void }) {
  const s = useSubagents(run).find((x) => x.id === id);
  return (
    <Sheet visible={!!id} title={s?.title ?? "Sub-agent"} subtitle="Sub-agent of this session's run" onClose={onClose} testID="subagent-sheet">
      {s ? <SubagentBody s={s} /> : <T v="small" muted>Loading…</T>}
    </Sheet>
  );
}

const st = StyleSheet.create({
  strip: { paddingBottom: space.sm, gap: 6 },
  stripHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  chips: { gap: space.sm, paddingRight: space.sm },
  chip: { width: 230, gap: 2, paddingHorizontal: space.md, paddingVertical: 7, borderRadius: radius.md, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface },
  chipOpen: { borderColor: color.accent, backgroundColor: color.surface2 },
  chipTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  badge: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.pill, borderWidth: 1 },
  prompt: { backgroundColor: color.bg, borderRadius: radius.sm, padding: space.md, borderWidth: 1, borderColor: color.border },
  working: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 6 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.accent },
  panel: { flex: 1, backgroundColor: color.bg },
  panelHead: { flexDirection: "row", alignItems: "center", gap: space.sm, paddingHorizontal: space.lg, minHeight: 60, borderBottomWidth: 1, borderBottomColor: color.border },
});
