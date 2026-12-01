import React from "react";
import { Placeholder } from "../../src/components/lists";
import { NotesFrame } from "../../src/components/NotesAsk";
import { NotesHome } from "../../src/components/NotesHome";

/**
 * The Notes tab is the Obsidian vault: Today, Recent, Browse and Search on the left, the note on the right when there is room,
 * and the Ask panel (a conversation with the Notes agent) beside them or, on a phone, in a sheet.
 */
export default function NotesTab() {
  return <NotesFrame show="list" list={<NotesHome />} detail={<Placeholder icon="book-open" title="Pick a note" body="Notes are read from your vault. Dictate into today's note with the mic, or ask the Notes agent with Ask." />} />;
}
