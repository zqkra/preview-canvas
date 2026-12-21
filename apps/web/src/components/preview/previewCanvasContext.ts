import { createContext } from "react";

interface PreviewCanvasHost {
  readonly workspaceRoot: string | null;
  readonly workspaceRevision: string | null;
  readonly activeRunId: string | null;
  readonly draft: boolean;
  readonly bottomInset: number;
  readonly dock: ((node: HTMLDivElement | null) => void) | undefined;
}

export const PreviewCanvasContext = createContext<PreviewCanvasHost>({
  workspaceRoot: null,
  workspaceRevision: null,
  activeRunId: null,
  draft: true,
  bottomInset: 0,
  dock: undefined,
});
