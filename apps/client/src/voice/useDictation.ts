import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "react-native";
import { syncStore } from "../sync/session";
import { joinSegments, utteranceVerdict } from "./handsfreeTiming";
import { createRecognizer, ensureVoicePermission, voiceAvailability, type Availability, type VoiceInput } from "./VoiceInput";

export type DictationState = "idle" | "listening" | "denied" | "error";

function contextualStrings(): string[] {
  const e = syncStore.getState().entities;
  const out = new Set<string>();
  for (const a of Object.values(e.agents)) out.add(a.name);
  for (const t of Object.values(e.threads)) out.add(t.title);
  for (const i of Object.values(e.inbox_items)) if (i.clientLabel) out.add(i.clientLabel);
  // Client names and their "also heard as" variants from the vault's Clients.md, so the recognizer gets them right.
  for (const a of Object.values(e.agents)) for (const h of a.vault?.hints ?? []) out.add(h);
  return [...out];
}

const buzz = (kind: "start" | "stop") => {
  if (Platform.OS === "web") return;
  void Haptics.impactAsync(kind === "start" ? Haptics.ImpactFeedbackStyle.Medium : Haptics.ImpactFeedbackStyle.Light).catch(() => {});
};

/**
 * Push-to-talk dictation. `onPartial` fires with the live transcript, `onFinal` once per utterance.
 * `availability` is "unavailable" when the device has no speech service; the UI says so plainly.
 *
 * `cancel()` stops and throws away what was heard (`onCancel` fires, `onFinal` does not).
 * On the desktop the final text arrives a moment after `stop()`: `finishing` is true for that moment,
 * and `notice` says what the engine is doing while its model is loaded or downloaded.
 *
 * mode "handsfree" (the Hands-free screen): one utterance per `start()`. The phone listens continuously and the
 * utterance ends after a pause of about two seconds (handsfreeTiming.ts); `onPartial` gets everything heard so
 * far and `onFinal` fires once, with all of it. Nothing heard: `onNoSpeech`. `onError` gets the error code.
 * `contextualStrings` replaces the default recognition hints.
 */
export function useDictation(handlers: {
  onPartial?: (text: string) => void; onFinal?: (text: string) => void; onCancel?: () => void; mode?: "ptt" | "handsfree";
  onNoSpeech?: () => void; onError?: (code: string) => void; contextualStrings?: () => string[];
}) {
  const availability: Availability = useMemo(() => voiceAvailability(), []);
  const [state, setState] = useState<DictationState>("idle");
  const [partial, setPartial] = useState("");
  const [level, setLevel] = useState(0);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const rec = useRef<VoiceInput | null>(null);
  const cancelled = useRef(false);
  const busy = useRef<"no" | "listening" | "finishing">("no");
  const waiters = useRef<Array<() => void>>([]);
  const started = useRef(false); // the recognizer itself is running (permission was granted)
  const h = useRef(handlers);
  h.current = handlers;
  const lastPartial = useRef("");
  const gotFinal = useRef(false);
  // Hands-free: the utterance's finished segments, when listening started and when words were last heard.
  const hf = useRef<{ on: boolean; finals: string[]; startedAt: number; wordsAt: number | null; errored: boolean; timer: ReturnType<typeof setInterval> | null }>({ on: false, finals: [], startedAt: 0, wordsAt: null, errored: false, timer: null });
  const stopTimer = () => {
    if (hf.current.timer) clearInterval(hf.current.timer);
    hf.current.timer = null;
  };

  useEffect(() => {
    const r = createRecognizer();
    rec.current = r;
    const offs = [
      r.on("partial", (t: string) => {
        if (cancelled.current) return;
        lastPartial.current = t;
        if (hf.current.on) {
          if (t.trim()) hf.current.wordsAt = Date.now();
          const all = joinSegments(hf.current.finals, t);
          setPartial(all);
          h.current.onPartial?.(all);
          return;
        }
        setPartial(t);
        h.current.onPartial?.(t);
      }),
      r.on("final", (t: string) => {
        if (!t || cancelled.current) return;
        lastPartial.current = "";
        if (hf.current.on) {
          // Kept until the utterance ends; delivered once, whole.
          hf.current.finals.push(t);
          hf.current.wordsAt = Date.now();
          const all = joinSegments(hf.current.finals, "");
          setPartial(all);
          h.current.onPartial?.(all);
          return;
        }
        gotFinal.current = true;
        setPartial("");
        h.current.onFinal?.(t);
      }),
      r.on("volume", (v: number) => setLevel(Math.max(0, Math.min(1, (v + 2) / 12)))),
      r.on("error", (e: { code: string; message: string }) => {
        setErrorText(e.code === "not-allowed" ? "Microphone permission is off" : e.code === "service-not-allowed" || e.code === "language-not-supported" ? "Speech recognition unavailable on this device" : e.message || "Speech recognition failed");
        setState(e.code === "not-allowed" ? "denied" : "error");
        hf.current.errored = true;
        h.current.onError?.(e.code);
      }),
      r.on("status", (st: { phase: string; progress?: number }) => {
        setNotice(st.phase === "downloading" ? `Downloading the speech model${st.progress ? ` (${st.progress}%)` : ""}. This happens once. Keep talking, nothing is lost.` : st.phase === "loading" ? "Getting the speech model ready…" : null);
      }),
      r.on("end", () => {
        stopTimer();
        if (hf.current.on) {
          hf.current.on = false;
          const all = joinSegments(hf.current.finals, lastPartial.current);
          hf.current.finals = [];
          if (!cancelled.current) {
            if (all) h.current.onFinal?.(all);
            else if (!hf.current.errored) h.current.onNoSpeech?.();
          }
        }
        // Some recognizers end without a final result; keep what was heard.
        else if (!cancelled.current && !gotFinal.current && lastPartial.current) h.current.onFinal?.(lastPartial.current);
        busy.current = "no";
        started.current = false;
        setFinishing(false);
        setNotice(null);
        waiters.current.splice(0).forEach((w) => w());
        lastPartial.current = "";
        setPartial("");
        setLevel(0);
        setState((s) => (s === "listening" ? "idle" : s));
        buzz("stop");
      }),
    ];
    return () => {
      stopTimer();
      hf.current.on = false;
      offs.forEach((o) => o());
      // Leaving the screen: the desktop engine drops the dictation instead of running a last pass nobody will see.
      if (r.slowFinal && r.cancel) r.cancel();
      else r.stop();
    };
  }, []);

  /** Starts listening. Resolves false when it could not start (no recognizer, no permission, or still busy). */
  const start = useCallback(async (): Promise<boolean> => {
    if (availability !== "available" || busy.current !== "no") return false;
    busy.current = "listening";
    cancelled.current = false;
    setErrorText(null);
    const ok = await ensureVoicePermission(); // asked at first use, not at launch
    if (!ok) {
      busy.current = "no";
      setState("denied");
      setErrorText("Microphone permission is off");
      return false;
    }
    gotFinal.current = false;
    lastPartial.current = "";
    setState("listening");
    buzz("start");
    started.current = true;
    const mode = h.current.mode ?? "ptt";
    if (mode === "handsfree") {
      stopTimer();
      hf.current = { on: true, finals: [], startedAt: Date.now(), wordsAt: null, errored: false, timer: null };
      // The utterance ends here, not at the recognizer's own (much shorter) end of speech.
      hf.current.timer = setInterval(() => {
        const u = hf.current;
        if (!u.on || busy.current !== "listening") return;
        const now = Date.now();
        const heard = !!joinSegments(u.finals, lastPartial.current);
        const v = utteranceVerdict({ msSinceStart: now - u.startedAt, msSinceWords: u.wordsAt == null ? null : now - u.wordsAt, heard });
        if (v === "continue") return;
        stopTimer();
        busy.current = "finishing";
        rec.current?.stop();
      }, 250);
    }
    rec.current?.start({ mode, contextualStrings: h.current.contextualStrings?.() ?? contextualStrings() });
    return true;
  }, [availability]);

  /** Stops listening. The promise resolves once the recognizer has delivered its final text. */
  const stop = useCallback((): Promise<void> => {
    const r = rec.current;
    if (!r || busy.current === "no" || !started.current) return Promise.resolve();
    const done = new Promise<void>((resolve) => waiters.current.push(resolve));
    if (busy.current === "listening") {
      busy.current = "finishing";
      if (r.slowFinal) setFinishing(true);
      r.stop();
    }
    return done;
  }, []);

  /** Stops and throws away this dictation, including text that is still being worked out. */
  const cancel = useCallback(() => {
    const r = rec.current;
    if (!r || busy.current === "no" || !started.current) return;
    cancelled.current = true;
    stopTimer();
    lastPartial.current = "";
    setPartial("");
    if (r.cancel) r.cancel();
    else r.stop();
    h.current.onCancel?.();
  }, []);

  return {
    availability, state, partial, level, errorText, start, stop, cancel, finishing, notice,
    /** True when the final text takes a moment after stopping (desktop). */
    slowFinal: !!rec.current?.slowFinal,
    listening: state === "listening",
  };
}
