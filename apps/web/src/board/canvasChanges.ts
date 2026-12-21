import type { ScopedThreadRef } from "@t3tools/contracts";

import { useEffect, useRef } from "react";

import { useThreadHistory } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";

import { nextHistoryLoad } from "./canvasArrival";
/**
 * Loads a thread's older turns while its canvas is open, so the canvas shows every visual the
 * thread made; the chat itself loads only its recent turns until it is scrolled up.
 */
export function useWholeThreadHistory(ref: ScopedThreadRef | null): void {
  const next = nextHistoryLoad(useThreadHistory(ref));
  const loadEarlier = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load the canvas's earlier turns",
    reportFailure: false,
  });
  const asked = useRef<string | null>(null);
  const environmentId = ref?.environmentId ?? null;
  const threadId = ref?.threadId ?? null;
  const cursor = next?.cursor ?? null;
  const gapSeamItemId = next?.gapSeamItemId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server for older turns, which only it has; each cursor once, so a load that brings nothing new ends it
  useEffect(() => {
    if (environmentId === null || threadId === null || cursor === null) return;
    if (asked.current === cursor) return;
    asked.current = cursor;
    void loadEarlier({
      environmentId,
      input: { threadId, ...(gapSeamItemId === undefined ? {} : { gapSeamItemId }) },
    });
  }, [environmentId, threadId, cursor, gapSeamItemId, loadEarlier]);
}
