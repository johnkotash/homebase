import { describe, expect, it } from "vitest";
import { parseNote } from "../src/vault/noteMarkdown";
import { markParts } from "../src/sessionFind";

describe("note rendering details", () => {
  it("keeps the language of a fenced block, so a ```mermaid block is drawn as a diagram", () => {
    const n = parseNote(["# Pieces", "", "```mermaid", "flowchart LR", "  A --> B", "```", "", "```ts", "const x = 1;", "```", "", "~~~", "plain", "~~~"].join("\n"));
    const code = n.blocks.filter((b) => b.t === "code");
    expect(code).toEqual([
      { t: "code", text: "flowchart LR\n  A --> B", line: 3, lang: "mermaid" },
      { t: "code", text: "const x = 1;", line: 8, lang: "ts" },
      { t: "code", text: "plain", line: 12, lang: "" },
    ]);
    expect(parseNote("```Mermaid\ngraph TD\n```").blocks[0]).toMatchObject({ lang: "mermaid" });
  });

  it("finds every word of the query in a reply, case-insensitively, for the yellow marks", () => {
    expect(markParts("Deploy the Hub, then restart the hub", "hub")).toEqual([
      { text: "Deploy the ", hit: false }, { text: "Hub", hit: true }, { text: ", then restart the ", hit: false }, { text: "hub", hit: true },
    ]);
  });
});
