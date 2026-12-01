/**
 * Find in a session (Ctrl+F): which items of the chat contain the words, newest last. Pure, so it is tested.
 * Matching ignores case and runs of whitespace; every word must appear, in any order.
 */
export interface Findable { key: string; text: string }

export function findTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

export function findMatches(items: Findable[], query: string): string[] {
  const terms = findTerms(query);
  if (!terms.length) return [];
  const out: string[] = [];
  for (const it of items) {
    const hay = it.text.toLowerCase();
    if (terms.every((t) => hay.includes(t))) out.push(it.key);
  }
  return out;
}

/** The match to show after a step: Enter goes to an older one (up the chat), Shift+Enter to a newer one. Wraps around. */
export function stepMatch(count: number, current: number, dir: "older" | "newer"): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return count - 1;
  return dir === "older" ? (current - 1 + count) % count : (current + 1) % count;
}

/** Splits text into plain and matching parts, to mark the words in a message. */
export function markParts(text: string, query: string): Array<{ text: string; hit: boolean }> {
  const terms = findTerms(query).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!terms.length || !text) return [{ text, hit: false }];
  const re = new RegExp(`(${terms.join("|")})`, "gi");
  const parts: Array<{ text: string; hit: boolean }> = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    if (at > last) parts.push({ text: text.slice(last, at), hit: false });
    parts.push({ text: m[0], hit: true });
    last = at + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), hit: false });
  return parts;
}
