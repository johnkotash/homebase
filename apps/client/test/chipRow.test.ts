import { describe, expect, it } from "vitest";
import { edges, pageTarget, wheelDelta } from "../src/chipRow";

describe("chip row", () => {
  it("shows arrows only where there is more to see", () => {
    expect(edges(0, 400, 380)).toEqual({ overflow: false, left: false, right: false });
    expect(edges(0, 400, 401)).toEqual({ overflow: false, left: false, right: false }); // rounding slack
    expect(edges(0, 400, 900)).toEqual({ overflow: true, left: false, right: true });
    expect(edges(250, 400, 900)).toEqual({ overflow: true, left: true, right: true });
    expect(edges(500, 400, 900)).toEqual({ overflow: true, left: true, right: false });
    expect(edges(499, 400, 900)).toEqual({ overflow: true, left: true, right: false });
  });

  it("pages by most of a view and stops at the ends", () => {
    expect(pageTarget(0, 400, 900, 1)).toBe(280);
    expect(pageTarget(400, 400, 900, 1)).toBe(500);
    expect(pageTarget(100, 400, 900, -1)).toBe(0);
    expect(pageTarget(0, 60, 900, 1)).toBe(80); // never less than 80 px
  });

  it("turns a vertical wheel sideways and keeps a trackpad's sideways move", () => {
    expect(wheelDelta(0, 120)).toBe(120);
    expect(wheelDelta(-30, 5)).toBe(-30);
  });
});
