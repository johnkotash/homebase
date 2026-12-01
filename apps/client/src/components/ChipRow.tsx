import React, { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type StyleProp, type ViewStyle } from "react-native";
import { DRAG_SLOP, edges, pageTarget, wheelDelta, type Edges } from "../chipRow";
import { color } from "../theme";
import { Icon } from "./ui";

/**
 * A row of chips that is wider than the screen. On a phone it swipes, as before. On desktop and the web,
 * where a mouse has no sideways swipe: the wheel and the trackpad scroll it while the pointer is over it,
 * it can be dragged with the left button, and ‹ › buttons with faded edges show when there is more to see.
 * The selected chip is scrolled into view.
 */
export function ChipRow({ children, contentContainerStyle, style, testID }: {
  children: React.ReactNode; contentContainerStyle?: StyleProp<ViewStyle>; style?: StyleProp<ViewStyle>; testID?: string;
}) {
  const ref = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const x = useRef(0);
  const view = useRef(0);
  const content = useRef(0);
  const [edge, setEdge] = useState<Edges>({ overflow: false, left: false, right: false });
  const web = Platform.OS === "web";

  const update = useCallback(() => {
    const next = edges(x.current, view.current, content.current);
    setEdge((cur) => (cur.overflow === next.overflow && cur.left === next.left && cur.right === next.right ? cur : next));
  }, []);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    x.current = e.nativeEvent.contentOffset.x;
    update();
  }, [update]);
  const onLayout = useCallback((e: LayoutChangeEvent) => {
    view.current = e.nativeEvent.layout.width;
    update();
  }, [update]);
  const onContentSizeChange = useCallback((w: number) => {
    content.current = w;
    update();
  }, [update]);
  const page = (dir: 1 | -1) => ref.current?.scrollTo({ x: pageTarget(x.current, view.current, content.current, dir), animated: true });

  // Desktop: the wheel, a left-button drag, and the selected chip brought into view.
  useEffect(() => {
    if (!web) return;
    const node = (ref.current as any)?.getScrollableNode?.() as HTMLElement | undefined;
    if (!node?.addEventListener) return;
    const onWheel = (e: WheelEvent) => {
      if (node.scrollWidth <= node.clientWidth + 2) return; // nothing to scroll: let the page have the wheel
      const d = wheelDelta(e.deltaX, e.deltaY);
      const before = node.scrollLeft;
      node.scrollLeft += d;
      // At an end, the wheel goes back to scrolling the page.
      if (node.scrollLeft !== before) e.preventDefault();
    };
    let start: { x: number; left: number; id: number } | null = null;
    let dragged = false;
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || e.pointerType === "touch") return;
      start = { x: e.clientX, left: node.scrollLeft, id: e.pointerId };
      dragged = false;
    };
    const move = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.id) return;
      const dx = e.clientX - start.x;
      if (!dragged && Math.abs(dx) < DRAG_SLOP) return;
      if (!dragged) {
        dragged = true;
        node.setPointerCapture?.(e.pointerId);
        node.style.cursor = "grabbing";
      }
      node.scrollLeft = start.left - dx;
    };
    const up = (e: PointerEvent) => {
      if (!start || e.pointerId !== start.id) return;
      node.releasePointerCapture?.(e.pointerId);
      node.style.cursor = "";
      start = null;
    };
    // The click that ends a drag does not also press the chip under the pointer.
    const click = (e: MouseEvent) => {
      if (!dragged) return;
      dragged = false;
      e.preventDefault();
      e.stopPropagation();
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    node.addEventListener("pointerdown", down);
    node.addEventListener("pointermove", move);
    node.addEventListener("pointerup", up);
    node.addEventListener("pointercancel", up);
    node.addEventListener("click", click, true);
    const resize = () => {
      view.current = node.clientWidth;
      content.current = node.scrollWidth;
      x.current = node.scrollLeft;
      update();
    };
    window.addEventListener("resize", resize);
    return () => {
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("pointerdown", down);
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerup", up);
      node.removeEventListener("pointercancel", up);
      node.removeEventListener("click", click, true);
      window.removeEventListener("resize", resize);
    };
  }, [web, update]);

  // The selected chip in view: on first show, and whenever the selection changes.
  const selectedKey = selectedSignature(children);
  useEffect(() => {
    if (!web) return;
    const node = (ref.current as any)?.getScrollableNode?.() as HTMLElement | undefined;
    const sel = node?.querySelector?.('[aria-selected="true"]') as HTMLElement | null | undefined;
    if (!node || !sel) return;
    const t = setTimeout(() => {
      const a = sel.getBoundingClientRect(), b = node.getBoundingClientRect();
      if (a.left < b.left + 28) node.scrollLeft -= b.left + 28 - a.left;
      else if (a.right > b.right - 28) node.scrollLeft += a.right - (b.right - 28);
    }, 50);
    return () => clearTimeout(t);
  }, [web, selectedKey]);

  return (
    <View style={[st.wrap, style]} testID={testID}>
      <ScrollView ref={ref} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={contentContainerStyle}
        onScroll={onScroll} scrollEventThrottle={32} onLayout={onLayout} onContentSizeChange={onContentSizeChange}
        keyboardShouldPersistTaps="handled">
        {children}
      </ScrollView>
      {web && edge.left ? (
        <View style={[st.edge, st.left, st.fadeLeft]} pointerEvents="box-none">
          <Pressable onPress={() => page(-1)} style={({ hovered }: any) => [st.arrow, hovered && { backgroundColor: color.surface3 }]}
            accessibilityRole="button" accessibilityLabel="Scroll left" testID={testID ? `${testID}-left` : undefined}>
            <Icon name="chevron-left" size={15} tone={color.text} />
          </Pressable>
        </View>
      ) : null}
      {web && edge.right ? (
        <View style={[st.edge, st.right, st.fadeRight]} pointerEvents="box-none">
          <Pressable onPress={() => page(1)} style={({ hovered }: any) => [st.arrow, hovered && { backgroundColor: color.surface3 }]}
            accessibilityRole="button" accessibilityLabel="Scroll right" testID={testID ? `${testID}-right` : undefined}>
            <Icon name="chevron-right" size={15} tone={color.text} />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

/** Which children are selected, as a string: the row re-centres when it changes. */
function selectedSignature(children: React.ReactNode): string {
  const out: number[] = [];
  React.Children.forEach(children, (c, i) => {
    if (React.isValidElement(c) && (c.props as any)?.selected) out.push(i);
  });
  return out.join(",");
}

const st = StyleSheet.create({
  wrap: { position: "relative" },
  edge: { position: "absolute", top: 0, bottom: 0, width: 44, justifyContent: "center" },
  left: { left: 0, alignItems: "flex-start" },
  right: { right: 0, alignItems: "flex-end" },
  // Faded edges over the chips (web only: a CSS gradient), with the arrow on top.
  fadeLeft: { backgroundImage: `linear-gradient(to right, ${color.bg} 45%, transparent)` } as any,
  fadeRight: { backgroundImage: `linear-gradient(to left, ${color.bg} 45%, transparent)` } as any,
  arrow: {
    width: 26, height: 26, borderRadius: 13, alignItems: "center", justifyContent: "center",
    backgroundColor: color.surface2, borderWidth: 1, borderColor: color.border, marginHorizontal: 2,
  },
});
