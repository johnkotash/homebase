import { useKeepAwake } from "expo-keep-awake";
import { Redirect, router } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { newId, type Approval, type InboxItem } from "@homebase/protocol";
import { PriorityChip, RiskBadge } from "../src/components/bits";
import { saveCapture } from "../src/components/QuickCapture";
import { Icon, IconBtn, T, type IconName } from "../src/components/ui";
import { SOURCE, senderName } from "../src/format";
import {
  contextualStrings, emptyTurnLine, handsfreeTitle, newApprovalLine, orchestratorState, pickHandsfreeThread, routeUtterance,
  startLine, turnPhase, turnReply, turnRuns, unavailableLine, type HandsfreeCommand, type TurnPhase,
} from "../src/handsfree";
import { features } from "../src/platform";
import { byUrgency, isOpen, useList, useMap, useNow, usePendingApprovals } from "../src/sync/hooks";
import { mutate, syncStore } from "../src/sync/session";
import { color, radius, riskColor, space, tint } from "../src/theme";
import { todayIn } from "../src/vault/pure";
import { speak, stopSpeaking } from "../src/voice/tts";
import { useDictation } from "../src/voice/useDictation";
import { ensureVoicePermission } from "../src/voice/VoiceInput";

type QueueItem = { key: string; kind: "approval"; approval: Approval } | { key: string; kind: "inbox"; item: InboxItem };

/** A request to the Orchestrator and its follow-ups, until every run they went into has finished and been read. */
interface Turn {
  threadId: string;
  msgIds: string[];
  startedAt: number;
  handled: Set<string>;
  spoken: Set<string>;
  notices: Set<string>;
  /** When a finished run was first seen with nothing to read: its words may still be on the way. */
  emptySince: Map<string, number>;
}

/** No speech this many times in a row (outside a turn): hands-free pauses and waits for a tap. */
const MAX_MISSES = 3;
/** A run that finished with no words yet: wait this long for its message before saying so. */
const REPLY_GRACE_MS = 4_000;
/** A request the hub has not taken after this long: say so once. */
const SEND_SLOW_MS = 20_000;
const FATAL_ERRORS = new Set(["not-allowed", "service-not-allowed", "language-not-supported"]);

/**
 * Hands-free is for the phone. The desktop window and the browser have no entry to it, and a link
 * or an old bookmark to /drive lands on Home there, so its wake lock, speech and listening never start.
 */
export default function DriveRoute() {
  if (!features.drivingMode) return <Redirect href="/" />;
  return <HandsFree />;
}

/**
 * Hands-free mode: a spoken conversation with the Orchestrator, for the car. Listens, sends what was said
 * (or acts on a short command, src/handsfree.ts), reads the reply aloud and listens again; it never listens
 * while it speaks. The queue (pending approvals, then P0, then P1) is still walked on request.
 */
function HandsFree() {
  useKeepAwake();
  const insets = useSafeAreaInsets();
  const now = useNow(1_000);
  const approvals = usePendingApprovals();
  const items = useList("inbox_items");
  const agents = useMap("agents");
  const messages = useMap("messages");
  const runs = useMap("runs");
  const orch = useMemo(() => orchestratorState(Object.values(agents)), [agents]);

  const [skipped, setSkipped] = useState<string[]>([]);
  const [inQueue, setInQueue] = useState(false);
  const [on, setOn] = useState(false);
  const [paused, setPaused] = useState(false);
  const [said, setSaid] = useState("");
  const [heard, setHeard] = useState("");
  const [speaking, setSpeaking] = useState(false);
  const [work, setWork] = useState<TurnPhase | null>(null);

  const onRef = useRef(false);
  const pausedRef = useRef(false);
  const exiting = useRef(false);
  const speechId = useRef(0);
  const speakingRef = useRef(false);
  const lines = useRef<string[]>([]);
  const words = useRef("");
  const misses = useRef(0);
  const threadRef = useRef<string | null>(null);
  const turnRef = useRef<Turn | null>(null);
  const inQueueRef = useRef(false);
  inQueueRef.current = inQueue;

  const queue = useMemo<QueueItem[]>(() => {
    const open = items.filter(isOpen).sort(byUrgency);
    const q: QueueItem[] = [
      ...approvals.map((a) => ({ key: a.id, kind: "approval" as const, approval: a })),
      ...open.filter((i) => i.priority === "P0").map((i) => ({ key: i.id, kind: "inbox" as const, item: i })),
      ...open.filter((i) => i.priority === "P1").map((i) => ({ key: i.id, kind: "inbox" as const, item: i })),
    ];
    // Skipped items go to the back; a high-risk approval stays at the top (it needs hands).
    return [...q.filter((x) => !skipped.includes(x.key)), ...q.filter((x) => skipped.includes(x.key))];
  }, [approvals, items, skipped]);
  const current = queue[0];
  const urgent = useMemo(() => items.filter((i) => isOpen(i) && i.priority === "P0").length, [items]);

  /** "source, sender, one-line summary, what is being asked" */
  const script = useCallback((q: QueueItem | undefined): string => {
    if (!q) return "Your queue is clear. Nothing needs you right now.";
    if (q.kind === "approval") {
      const a = q.approval;
      const who = (a.agentId && agents[a.agentId]?.name) || "An agent";
      if (a.kind === "plan") return `${who} has a plan to review. This one needs your hands; I've kept it at the top.`;
      if (a.kind === "question") return `Question from ${who}. ${a.questions?.[0]?.question ?? a.title}. This one needs your hands; I've kept it at the top.`;
      if (a.risk === "high") return `Approval from ${who}. ${a.title}. High risk. This one needs your hands; I've kept it at the top.`;
      return `Approval from ${who}. ${a.title}. ${a.risk} risk. Approve ${a.title.toLowerCase()}? Say approve or deny.`;
    }
    const i = q.item;
    const parts = [`${i.priority === "P0" ? "Urgent" : "Today"}, from ${SOURCE[i.source].label}`, senderName(i.sender) ? `sent by ${senderName(i.sender)}` : "", i.title, i.snippet ?? ""];
    return `${parts.filter(Boolean).map((p) => p.replace(/[.!?\s]+$/, "")).join(". ")}. Say next, snooze, or reply.`;
  }, [agents]);

  const d = useDictation({
    mode: "handsfree",
    onPartial: (t) => {
      words.current = t;
      setHeard(t);
    },
    onFinal: (t) => {
      words.current = "";
      setHeard(t);
      misses.current = 0;
      self.current.onUtterance(t);
      setTimeout(() => self.current.flush(), 0);
    },
    onNoSpeech: () => {
      words.current = "";
      self.current.miss(false);
    },
    onError: (code) => {
      words.current = "";
      if (FATAL_ERRORS.has(code)) {
        self.current.turnOff(code === "not-allowed" ? "The microphone permission is off, so hands-free can't listen." : "Speech recognition isn't available on this phone. The buttons still work.");
        return;
      }
      self.current.miss(true);
    },
    contextualStrings: () => {
      const e = syncStore.getState().entities;
      return contextualStrings({ agents: Object.values(e.agents), projects: Object.values(e.projects), threads: Object.values(e.threads) });
    },
  });
  const canListen = d.availability === "available";

  // ---- speaking and listening: never both at once -------------------------------------------------------

  /** Starts listening when hands-free is on and nothing is waiting to be said. Retries while the last listen winds down. */
  const listen = (tries = 0) => {
    if (!onRef.current || pausedRef.current || exiting.current || speakingRef.current || lines.current.length || !canListen) return;
    words.current = "";
    void d.start().then((ok) => {
      if (!ok && tries < 12) setTimeout(() => self.current.listen(tries + 1), 300);
    });
  };

  /** Says the next waiting line, unless something is being said or the owner is mid-sentence; else listens. */
  const flush = () => {
    if (speakingRef.current || exiting.current) return;
    const next = lines.current[0];
    if (next === undefined) return listen();
    if (d.listening && words.current.trim()) return; // after their sentence (onFinal flushes)
    lines.current.shift();
    if (d.listening) d.cancel();
    const id = ++speechId.current;
    speakingRef.current = true;
    setSpeaking(true);
    setSaid(next);
    speak(next, {
      onDone: () => {
        if (id !== speechId.current) return; // a line that was cut off by a newer one
        speakingRef.current = false;
        setSpeaking(false);
        setTimeout(() => self.current.flush(), 200);
      },
    });
  };

  const say = (text: string) => {
    lines.current.push(text);
    self.current.flush();
  };

  /** Cuts off whatever is being said (a tap, turning off, leaving). */
  const hush = () => {
    lines.current = [];
    words.current = "";
    speechId.current++;
    speakingRef.current = false;
    setSpeaking(false);
    stopSpeaking();
  };

  const miss = (error: boolean) => {
    // Waiting for the Orchestrator, silence is expected: keep listening for a follow-up.
    if (!turnRef.current || error) misses.current++;
    if (misses.current >= MAX_MISSES) {
      pausedRef.current = true;
      setPaused(true);
      return say("I'll stop listening for now. Tap to talk.");
    }
    setTimeout(() => self.current.flush(), error ? 1_500 : 300);
  };

  // ---- on, off, pause ------------------------------------------------------------------------------------

  const turnOn = async (announce: boolean) => {
    exiting.current = false;
    onRef.current = true;
    pausedRef.current = false;
    misses.current = 0;
    setOn(true);
    setPaused(false);
    if (canListen && !(await ensureVoicePermission())) {
      return self.current.turnOff("The microphone permission is off, so hands-free can't listen. The buttons still work.");
    }
    if (announce) {
      const o = orchestratorState(Object.values(syncStore.getState().entities.agents));
      say(startLine({ approvals: approvals.length, urgent, orchestrator: o }));
      if (!o.ok) enterQueue();
    } else self.current.flush();
  };

  const turnOff = (line = "Hands-free is off. Tap to start again.") => {
    onRef.current = false;
    setOn(false);
    pausedRef.current = false;
    setPaused(false);
    d.cancel();
    hush();
    say(line);
  };

  /** The big button: start, resume after a pause, cut a reply short and listen, or turn off. */
  const toggle = () => {
    if (!onRef.current) return void turnOn(false);
    if (pausedRef.current) {
      pausedRef.current = false;
      setPaused(false);
      misses.current = 0;
      hush();
      return listen();
    }
    if (speakingRef.current) {
      hush();
      return listen();
    }
    turnOff();
  };

  const exit = () => {
    exiting.current = true;
    onRef.current = false;
    d.cancel();
    hush();
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  // ---- the queue -----------------------------------------------------------------------------------------

  const lastRead = useRef<string | null>(null);
  const enterQueue = () => {
    lastRead.current = null;
    if (inQueueRef.current) return say(script(current));
    setInQueue(true);
  };
  // While the queue is being walked, each item is read as it reaches the top.
  useEffect(() => {
    if (!inQueue) {
      lastRead.current = null;
      return;
    }
    const key = current?.key ?? "empty";
    if (lastRead.current === key) return;
    lastRead.current = key;
    say(script(current));
    if (!current) setInQueue(false);
  }, [inQueue, current?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const next = () => {
    if (!inQueue) return enterQueue();
    if (!current) return say(script(undefined));
    if (queue.length === 1) return say(`That's the only item. ${script(current)}`);
    setSkipped((s) => [...s.filter((k) => k !== current.key), current.key]);
  };
  const repeat = () => say(inQueue && current ? script(current) : said || "Nothing to repeat yet.");

  // ---- what was said -------------------------------------------------------------------------------------

  const local = (c: HandsfreeCommand) => {
    switch (c.cmd) {
      case "exit": return exit();
      case "stop": return turnOff();
      case "queue": return enterQueue();
      case "next": return next();
      case "repeat": return repeat();
      case "note":
        saveCapture("note", c.text, "voice");
        return say("Sent to today's note.");
      case "approve":
      case "deny": {
        if (!inQueue || current?.kind !== "approval") return say("There's no approval in front of you. Say read the queue to hear what's waiting.");
        const a = current.approval;
        // Voice alone never decides a high-risk action, a plan or a question.
        if (a.risk === "high" || a.kind !== "tool") return say("This one needs your hands; I've kept it at the top.");
        void mutate("approval.decide", { approvalId: a.id, decision: c.cmd });
        return say(c.cmd === "approve" ? "Approved." : "Denied.");
      }
      case "snooze":
        if (!inQueue || current?.kind !== "inbox") return say("Only inbox items can be snoozed. Say read the queue first.");
        void mutate("inbox.update", { itemId: current.item.id, status: "snoozed", snoozeUntil: now + 3_600_000 });
        return say("Snoozed for one hour. The deadline keeps running.");
      case "reply":
        if (current?.kind !== "inbox") return say("There's nothing to reply to.");
        saveCapture("note", `Reply draft for "${current.item.title}": ${c.text}`, "voice");
        void mutate("inbox.update", { itemId: current.item.id, status: "in_progress" });
        return say("Saved your reply in today's note. Nothing was sent.");
    }
  };

  /** Sends a request to the Orchestrator, in the Hands-free session (continued, or started). */
  const ask = (text: string) => {
    const e = syncStore.getState().entities;
    const o = orchestratorState(Object.values(e.agents));
    if (!o.ok) return say(unavailableLine(o));
    let threadId = threadRef.current;
    const kept = threadId ? e.threads[threadId] : undefined;
    if (!threadId || !kept || kept.archived || kept.agentId !== o.agent.id) {
      threadId = pickHandsfreeThread(Object.values(e.threads), o.agent.id, Date.now());
      if (!threadId) {
        threadId = newId("thr");
        void mutate("thread.create", { threadId, title: handsfreeTitle(todayIn(undefined, Date.now()).label), agentId: o.agent.id });
      }
      threadRef.current = threadId;
    }
    const messageId = newId("msg");
    const t = turnRef.current;
    const adding = !!t && t.threadId === threadId;
    if (t && adding) t.msgIds.push(messageId);
    else turnRef.current = { threadId, msgIds: [messageId], startedAt: Date.now(), handled: new Set(), spoken: new Set(), notices: new Set(), emptySince: new Map() };
    setWork((w) => w ?? "sending");
    void mutate("message.send", { threadId, messageId, text: text.slice(0, 20000), source: "voice" }).then((r) => {
      if (!r.ok && r.error) self.current.say(`I couldn't send that. ${r.error.message}`);
    });
    say(adding ? "Added." : "On it.");
  };

  const onUtterance = (t: string) => {
    const r = routeUtterance(t, { inQueue: inQueueRef.current && !!current });
    if (!r) return;
    if (r.to === "local") return local(r.command);
    setInQueue(false);
    ask(r.text);
  };

  // Callbacks from speech and timers reach the newest render through this.
  const self = useRef({ flush, listen, say, miss, turnOff, onUtterance });
  self.current = { flush, listen, say, miss, turnOff, onUtterance };

  // ---- following the Orchestrator's turn -----------------------------------------------------------------

  useEffect(() => {
    const t = turnRef.current;
    if (!t) return;
    const { runs: rs, waiting } = turnRuns(t.msgIds, messages);
    let phase: TurnPhase | null = waiting ? "sending" : null;
    if (waiting && Date.now() - t.startedAt > SEND_SLOW_MS && !t.notices.has("slow")) {
      t.notices.add("slow");
      say("Your request hasn't reached the Orchestrator yet. It stays queued and goes when the connection is back.");
    }
    for (const r of rs) {
      if (t.handled.has(r.runId)) continue;
      const run = runs[r.runId];
      const p = turnPhase(run, r.runId);
      if (p === "done") {
        const reply = turnReply(Object.values(messages), r.runId, r.firstMsgId, t.spoken);
        if (!reply.text) {
          const since = t.emptySince.get(r.runId) ?? Date.now();
          t.emptySince.set(r.runId, since);
          if (Date.now() - since < REPLY_GRACE_MS) {
            phase = phase ?? "working";
            continue;
          }
        }
        reply.ids.forEach((id) => t.spoken.add(id));
        t.handled.add(r.runId);
        say(reply.text || emptyTurnLine(run?.status, run?.error));
        continue;
      }
      if (p === "approval" && !t.notices.has(`approval:${r.runId}`)) {
        t.notices.add(`approval:${r.runId}`);
        const a = Object.values(syncStore.getState().entities.approvals).find((x) => x.runId === r.runId && x.status === "pending");
        say(`The Orchestrator is waiting on your approval${a ? `: ${a.title}` : ""}. Say read the queue to hear it.`);
      }
      if (p === "offline" && !t.notices.has(`offline:${r.runId}`)) {
        t.notices.add(`offline:${r.runId}`);
        say("The Orchestrator's connector is offline. Your request is saved, and I'll read the reply when it's back.");
      }
      if (phase !== "sending") phase = p;
    }
    if (!waiting && rs.every((r) => t.handled.has(r.runId))) {
      turnRef.current = null;
      misses.current = 0;
      phase = null;
    }
    setWork(phase);
  }, [messages, runs, now]); // eslint-disable-line react-hooks/exhaustive-deps

  // A pending approval that arrives during the conversation is announced between turns.
  const knownApprovals = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!knownApprovals.current) {
      knownApprovals.current = new Set(approvals.map((a) => a.id));
      return;
    }
    const known = knownApprovals.current;
    const fresh = approvals.filter((a) => !known.has(a.id));
    fresh.forEach((a) => known.add(a.id));
    // The Orchestrator's own approval is said with its turn.
    const own = new Set(turnRef.current ? turnRuns(turnRef.current.msgIds, syncStore.getState().entities.messages).runs.map((r) => r.runId) : []);
    const news = fresh.filter((a) => !own.has(a.runId));
    if (!news.length || inQueueRef.current || !onRef.current) return;
    const who = (news[0].agentId && agents[news[0].agentId]?.name) || "an agent";
    say(newApprovalLine(news.length, news[0].title, who));
  }, [approvals]); // eslint-disable-line react-hooks/exhaustive-deps

  // Hands-free starts as the screen opens (the owner tapped Hands-free to get here) and stops as it closes.
  useEffect(() => {
    void turnOn(true);
    return () => {
      exiting.current = true;
      onRef.current = false;
      speechId.current++;
      stopSpeaking();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- the screen ----------------------------------------------------------------------------------------

  const showItem = inQueue && current ? current : null;
  const tone = showItem ? (showItem.kind === "approval" ? riskColor[showItem.approval.risk] : showItem.item.priority === "P0" ? color.p0 : color.p1) : d.listening ? color.accent : color.borderStrong;
  const state = !on ? "Hands-free off" : paused ? "Tap to talk" : d.listening ? "Listening" : speaking ? "Speaking" : work ? "Working" : "Ready";
  const workLine = work === "approval" ? "Orchestrator is waiting on an approval" : work === "offline" ? "Orchestrator is offline; your request is saved" : work === "sending" ? "Sending…" : work ? "Orchestrator is working…" : null;
  const lit = on && !paused;
  const Big = ({ label, icon, onPress }: { label: string; icon: IconName; onPress: () => void }) => (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} testID={`drive-${label.toLowerCase()}`}
      style={({ pressed }) => [st.big, pressed && { opacity: 0.75, transform: [{ scale: 0.98 }] }]}>
      <Icon name={icon} size={30} tone={color.text} />
      <T v="title" style={{ fontSize: 20 }}>{label}</T>
    </Pressable>
  );

  return (
    <View style={[st.root, { paddingBottom: Math.max(insets.bottom, space.lg) }]}>
      <View style={st.top}>
        <View style={st.h}><Icon name="headphones" tone={color.accent} /><T v="micro" tone={color.accent}>Hands-free</T></View>
        <T v="small" muted>{inQueue ? (queue.length ? `Queue · 1 of ${queue.length}` : "Queue clear") : `${approvals.length} waiting · ${urgent} urgent`}</T>
        <IconBtn icon="x" label="Exit hands-free" onPress={exit} tone={color.text} size={24} />
      </View>

      <View style={[st.card, { borderColor: tint(tone, 0.6) }]} accessibilityLiveRegion="polite">
        {showItem ? (
          <>
            <View style={st.h}>
              {showItem.kind === "approval" ? <RiskBadge risk={showItem.approval.risk} /> : <PriorityChip priority={showItem.item.priority} solid />}
              <T v="micro" tone={tone}>{showItem.kind === "approval" ? "Approval" : SOURCE[showItem.item.source].label}</T>
            </View>
            <T v="display" style={st.title} numberOfLines={4}>{showItem.kind === "approval" ? showItem.approval.title : showItem.item.title}</T>
            <T v="body" dim numberOfLines={3} style={{ fontSize: 17, lineHeight: 24 }}>
              {showItem.kind === "approval" ? `${(showItem.approval.agentId && agents[showItem.approval.agentId]?.name) || "Agent"} · ${showItem.approval.summary ?? ""}` : [senderName(showItem.item.sender), showItem.item.snippet].filter(Boolean).join(" · ")}
            </T>
          </>
        ) : (
          <>
            <View style={st.h}>
              <Icon name="cpu" size={16} tone={orch.ok ? color.textDim : color.textMuted} />
              <T v="micro" tone={orch.ok ? color.textDim : color.textMuted}>{orch.ok ? orch.agent.name : "Orchestrator unavailable"}</T>
            </View>
            {workLine ? <View style={st.h} testID="handsfree-working"><View style={st.dot} /><T v="body" tone={color.accent} style={{ fontSize: 18 }}>{workLine}</T></View> : null}
            <T v="display" style={st.reply} numberOfLines={9}>{said || (orch.ok ? "What do you need?" : orch.spoken)}</T>
          </>
        )}
        <View style={st.voiceLine}>
          <Icon name={d.listening ? "mic" : speaking ? "volume-2" : "message-circle"} size={20} tone={d.listening || speaking ? color.accent : color.textMuted} />
          <T v="body" numberOfLines={4} style={{ flex: 1, fontSize: 20, lineHeight: 27 }} tone={d.listening ? color.accent : color.textDim}>
            {!canListen ? (d.availability === "unavailable" ? "Speech recognition unavailable on this device. The buttons still work." : "No microphone here. The buttons still work.")
              : d.listening ? heard || "Listening…"
              : d.errorText && !on ? d.errorText
              : heard ? `You: “${heard}”` : "Say what you need, or: read the queue, note …, stop."}
          </T>
        </View>
      </View>

      <View style={st.buttons}>
        <Big label="Repeat" icon="rotate-ccw" onPress={repeat} />
        <Big label={inQueue ? "Next" : "Queue"} icon={inQueue ? "skip-forward" : "list"} onPress={next} />
      </View>
      <Pressable onPress={toggle} accessibilityRole="switch" accessibilityState={{ checked: lit }} testID="handsfree-toggle"
        accessibilityLabel={!on ? "Turn hands-free on" : paused ? "Tap to talk" : speaking ? "Stop speaking and listen" : "Turn hands-free off"}
        style={({ pressed }) => [st.toggle, lit && { backgroundColor: color.accent, borderColor: color.accent }, pressed && { opacity: 0.8 }]}>
        <View style={[st.toggleIcon, { transform: [{ scale: 1 + (d.listening ? d.level : 0) * 0.15 }] }]}>
          <Icon name={!on ? "mic-off" : d.listening || paused ? "mic" : speaking ? "volume-2" : "headphones"} size={34} tone={lit ? color.accentInk : color.text} />
        </View>
        <View style={{ flex: 1 }}>
          <T v="title" style={{ fontSize: 24 }} tone={lit ? color.accentInk : color.text}>{state}</T>
          <T v="small" tone={lit ? color.accentInk : color.textDim}>{!on ? "Tap to turn hands-free on" : paused ? "Listening is paused" : speaking ? "Tap to cut in" : "Tap to turn off"}</T>
        </View>
      </Pressable>
    </View>
  );
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000000", padding: space.lg, gap: space.lg },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  h: { flexDirection: "row", alignItems: "center", gap: space.sm },
  card: { flex: 1, borderWidth: 2, borderRadius: radius.xl, backgroundColor: color.surface, padding: space.xl, gap: space.md, justifyContent: "center" },
  title: { fontSize: 32, lineHeight: 38 },
  reply: { fontSize: 28, lineHeight: 36 },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: color.accent },
  voiceLine: { flexDirection: "row", alignItems: "flex-start", gap: space.sm, marginTop: space.md, paddingTop: space.md, borderTopWidth: 1, borderTopColor: color.border },
  buttons: { flexDirection: "row", gap: space.md },
  big: { flex: 1, minHeight: 96, borderRadius: radius.xl, borderWidth: 2, borderColor: color.borderStrong, backgroundColor: color.surface2, alignItems: "center", justifyContent: "center", gap: space.xs },
  toggle: { minHeight: 112, flexDirection: "row", alignItems: "center", gap: space.lg, paddingHorizontal: space.xl, borderRadius: radius.xl, borderWidth: 2, borderColor: color.borderStrong, backgroundColor: color.surface2 },
  toggleIcon: { width: 64, height: 64, alignItems: "center", justifyContent: "center" },
});
