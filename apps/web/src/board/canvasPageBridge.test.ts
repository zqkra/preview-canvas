import { describe, expect, it } from "vite-plus/test";

import { readPageMessage, withCanvasBridge } from "./canvasPageBridge";

const scriptOf = (html: string) =>
  /<script data-t3-canvas>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";

describe("canvas page bridge", () => {
  it("is a valid script for the whole page and for one screen", () => {
    for (const wholePage of [true, false]) {
      const html = withCanvasBridge("<html><head></head><body></body></html>", "/p/", wholePage);
      const script = scriptOf(html);
      expect(script).toContain(`const WHOLE = ${wholePage}`);
      // Parses only: running it needs a page.
      expect(() => new Function(script)).not.toThrow();
    }
  });

  it("accepts finite viewport coordinates and a positive screen size", () => {
    const scroll = {
      source: "t3-canvas-page",
      type: "viewport",
      frame: { x: 0, y: 650, w: 480, h: 320 },
    };
    expect(readPageMessage(scroll)).toEqual({ type: "viewport", frame: scroll.frame });
    for (const patch of [{ y: NaN }, { x: Infinity }, { h: 0 }, { w: -1 }]) {
      expect(readPageMessage({ ...scroll, frame: { ...scroll.frame, ...patch } })).toBeNull();
    }
  });

  it("reads where a page says its comments' elements are now", () => {
    expect(
      readPageMessage({
        source: "t3-canvas-page",
        type: "anchors",
        anchors: [
          { selector: "body > h1", at: { x: 24, y: 1380 } },
          { selector: "body > p", at: null },
          { selector: 4, at: null },
        ],
      }),
    ).toEqual({
      type: "anchors",
      anchors: [
        { selector: "body > h1", at: { x: 24, y: 1380 } },
        { selector: "body > p", at: null },
      ],
    });
  });

  it("reads the sections a page reports, and drops ones it cannot use", () => {
    expect(
      readPageMessage({
        source: "t3-canvas-page",
        type: "sections",
        sections: [
          { label: "The plan", rect: { x: 0, y: 800, w: 1280, h: 1868 } },
          { label: 3, rect: { x: 0, y: 0, w: 1, h: 1 } },
        ],
      }),
    ).toEqual({
      type: "sections",
      sections: [{ label: "The plan", rect: { x: 0, y: 800, w: 1280, h: 1868 } }],
    });
  });
});
