import React, { useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { color, radius, space } from "../theme";
import { T } from "./ui";

/**
 * A ```mermaid block in a note or an answer, drawn as a diagram (flowcharts, sequence diagrams, …). Web and the
 * desktop app only: Mermaid needs a browser page. On a phone, and when the diagram does not parse, the source is shown
 * as code with a line saying why. Mermaid is loaded only when a diagram is first shown, and runs with
 * securityLevel "strict" (no scripts or click handlers from the note).
 */
let loader: Promise<typeof import("mermaid").default> | null = null;
function loadMermaid() {
  loader ??= import("mermaid").then((m) => {
    const mermaid = m.default;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      themeVariables: {
        darkMode: true, background: color.bg, fontFamily: "system-ui, -apple-system, Segoe UI, sans-serif", fontSize: "14px",
        primaryColor: color.surface3, primaryTextColor: color.text, primaryBorderColor: color.borderStrong,
        secondaryColor: color.surface2, tertiaryColor: color.surface, lineColor: color.textDim, textColor: color.text,
        clusterBkg: color.surface, clusterBorder: color.borderStrong, edgeLabelBackground: color.surface2,
        noteBkgColor: color.surface2, noteTextColor: color.text, noteBorderColor: color.borderStrong,
      },
    });
    return mermaid;
  });
  return loader;
}

let seq = 0;

export function MermaidDiagram({ code, codeView }: { code: string; codeView: React.ReactNode }) {
  const web = Platform.OS === "web";
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(false);

  useEffect(() => {
    if (!web) return;
    let live = true;
    setError(null);
    void loadMermaid()
      .then((mermaid) => mermaid.render(`hb-mermaid-${Date.now().toString(36)}-${++seq}`, code))
      .then((r) => live && setSvg(r.svg))
      .catch((e: unknown) => {
        if (!live) return;
        setSvg(null);
        setError(String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200));
      });
    return () => {
      live = false;
    };
  }, [code, web]);

  if (!web || error) {
    return (
      <View style={{ gap: 4 }}>
        <T v="small" muted>{!web ? "Diagram: shown as a drawing on the desktop app and the web." : `This diagram could not be drawn: ${error}`}</T>
        {codeView}
      </View>
    );
  }
  return (
    <View style={st.wrap} testID="mermaid-diagram">
      <View style={st.bar}>
        <T v="micro" muted>DIAGRAM</T>
        <Pressable onPress={() => setShowCode((v) => !v)} accessibilityRole="button" hitSlop={8}>
          <T v="small" muted>{showCode ? "Show diagram" : "Show code"}</T>
        </Pressable>
      </View>
      {showCode ? codeView : svg ? (
        // The SVG Mermaid made from the note (sanitised by Mermaid in strict mode): its natural size up to the bubble's
        // width (Mermaid sizes it to 100% with a max-width), with a sideways scroll for a very wide chart.
        React.createElement("div", { style: { width: "100%", overflowX: "auto", padding: space.md, boxSizing: "border-box", textAlign: "center" }, dangerouslySetInnerHTML: { __html: svg } })
      ) : (
        <T v="small" muted style={{ padding: space.md }}>Drawing the diagram…</T>
      )}
    </View>
  );
}

const st = StyleSheet.create({
  wrap: { borderWidth: 1, borderColor: color.border, borderRadius: radius.sm, backgroundColor: color.surface },
  bar: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: space.md, paddingTop: 8 },
});
