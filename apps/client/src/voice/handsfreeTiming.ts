/**
 * Hands-free listening on the phone, the pure parts: the recognizer extras, and when an utterance is over.
 *
 * The phone's recognizer ends an utterance after well under a second of silence, which cuts off anyone who
 * pauses to think mid-request. Hands-free listens continuously where the platform allows (Android 13+, iOS,
 * the web) and ends the utterance itself: about two seconds after the last word was heard. Nothing heard at
 * all for a while ends it too, so the loop can count misses and pause instead of listening forever.
 */

/** A pause this long after the last word ends an utterance. */
export const HANDSFREE_END_SILENCE_MS = 2_000;
/** Nothing heard for this long after listening started: no speech. */
export const HANDSFREE_NO_SPEECH_MS = 9_000;
/** The longest utterance; anything still going is ended here and kept. */
export const HANDSFREE_MAX_MS = 90_000;

/**
 * Extras for the Android recognizer intent. Push-to-talk prefers the on-device model when there is one (fast,
 * private), as before. Hands-free does not: the network model is more accurate on long requests and uses the
 * biasing strings. Where continuous recognition is not available (Android 12 and older), hands-free asks the
 * recognizer to wait about two seconds of silence before it ends; some recognizers ignore these extras, which
 * then only costs their default behaviour.
 */
export function handsfreeIntentOptions(handsfree: boolean, continuous: boolean, onDevice: boolean): Record<string, unknown> | undefined {
  if (!handsfree) return onDevice ? { EXTRA_PREFER_OFFLINE: true } : undefined;
  if (continuous) return undefined;
  return {
    EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: HANDSFREE_END_SILENCE_MS,
    EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS: HANDSFREE_END_SILENCE_MS,
  };
}

export type UtteranceVerdict = "continue" | "finish" | "no-speech";

/**
 * What to do with a hands-free utterance now. `msSinceWords`: since the last partial or final result
 * (null: nothing heard yet). `heard`: there is text to keep.
 */
export function utteranceVerdict(i: { msSinceStart: number; msSinceWords: number | null; heard: boolean }, t = { endSilence: HANDSFREE_END_SILENCE_MS, noSpeech: HANDSFREE_NO_SPEECH_MS, max: HANDSFREE_MAX_MS }): UtteranceVerdict {
  if (i.msSinceStart >= t.max) return i.heard ? "finish" : "no-speech";
  if (!i.heard || i.msSinceWords == null) return i.msSinceStart >= t.noSpeech ? "no-speech" : "continue";
  return i.msSinceWords >= t.endSilence ? "finish" : "continue";
}

/** One utterance from continuous results: the finished segments, then what is still being heard. */
export function joinSegments(finals: string[], partial: string): string {
  return [...finals, partial].map((s) => s.trim()).filter(Boolean).join(" ");
}
