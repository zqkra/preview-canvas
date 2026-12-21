// Run from the repository root with Node after canvas:setup. No browser or agent required.
import * as NodeAssert from "node:assert/strict";
import { canvasRows } from "../src/board/canvasRows.ts";

const context = { threadId: "benchmark", workspaceRoot: "/fixture" };
function history(count) {
  const items = [];
  function add(type, fields) {
    const ordinal = items.length + 1;
    items.push({
      position: ordinal,
      item: {
        id: String(ordinal),
        threadId: context.threadId,
        ordinal,
        status: "completed",
        type,
        ...fields,
      },
    });
  }
  for (const action of ["Create", "Revise"]) {
    for (let i = 0; i < count; i++) {
      add("user_message", { text: action + " hero " + i });
      add("file_change", { fileName: "/fixture/hero-" + i + ".html" });
      add("assistant_message", {
        phase: "final_answer",
        streaming: false,
        text:
          action + " hero " + i + ".\nThe primary button stays above the fold on small screens.",
      });
    }
  }
  return items;
}

for (const count of [10, 100, 1000]) {
  const items = history(count);
  const run = () => canvasRows(items, context);
  const rows = run();
  NodeAssert.equal(rows.length, count);
  for (const [i, row] of rows.entries()) {
    NodeAssert.equal(row.visuals.length, 1);
    NodeAssert.equal(row.note.text.split("\n")[0], "Revise hero " + i + ".");
  }
  const batch = 1000 / count;
  const measure = () => {
    const start = performance.now();
    for (let i = 0; i < batch; i++) run();
    return (performance.now() - start) / batch;
  };
  for (let i = 0; i < 15; i++) measure();
  const times = Array.from({ length: 51 }, measure).sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      designs: count,
      items: items.length,
      batch,
      medianMs: times[25],
      p95Ms: times[48],
    }),
  );
}
