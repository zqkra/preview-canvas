import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type AssetResource,
  AuthFilesystemWriteScope,
  type EnvironmentId,
  type PreviewAnnotationPayload,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import {
  HTML_RENDER_COLUMN_WIDTH,
  htmlRenderFileName,
  htmlRenderFrameHeight,
} from "@t3tools/shared/htmlRender";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  MessageCircleIcon,
  PinIcon,
  MinusIcon,
  PlusIcon,
  CopyPlusIcon,
  EraserIcon,
  ExternalLinkIcon,
  FrameIcon,
  PencilIcon,
  MonitorIcon,
  SmartphoneIcon,
  TabletIcon,
  ChevronDownIcon,
  PauseIcon,
  PlayIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  memo,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { useComposerDraftStore, useComposerPreviewAnnotations } from "~/composerDraftStore";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";
import ChatMarkdown from "~/components/ChatMarkdown";
import { HtmlRenderDocument } from "~/components/files/BrowserDocumentFrame";
import {
  Menu,
  MenuTrigger,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuShortcut,
} from "~/components/ui/menu";
import { Button } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { observeResize } from "~/lib/observeResize";
import { cn, randomUUID } from "~/lib/utils";
import { useThreadVisibleTurnItems } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";

import {
  ABOVE_PAGES,
  CanvasToolbar,
  type CanvasTool,
  CommentCard,
  CommentComposer,
  CommentPinView,
  DraftPinView,
  ResolvedCommentsButton,
  SectionCommentButton,
  SelectionCommentButton,
  COMMENT_CURSOR,
  UNZOOM,
} from "./CanvasCommentViews";
import {
  type CanvasArea,
  canvasCommentAnnotation,
  canvasCommentFollowUp,
  canvasGroupCommentAnnotation,
  type CanvasCommentKind,
  type CanvasCommentPin,
  canvasCommentPins,
  type CanvasMark,
  type CanvasPageLayout,
  markPinSpot,
  nextCanvasCommentNumber,
  pageProjection,
  placeOnPage,
  previewForPin,
} from "./canvasComments";
import {
  hoverPageElement,
  offlineCanvasPage,
  clearPagePick,
  freezePage,
  PAGE_MAX_HEIGHT,
  PAGE_VIEWPORT_HEIGHT,
  PAGE_VIEWPORT_WIDTH,
  type PageAnchor,
  type PageBlock,
  type PageBox,
  type PageMessage,
  pageFrameSize,
  type PageSection,
  type PageSelection,
  type PickedPageElement,
  readPageMessage,
  requestPageAnchors,
  requestPageArea,
  requestPagePick,
  withCanvasBridge,
} from "./canvasPageBridge";
import {
  CANVAS_LAYOUT,
  copyVisualId,
  nextVariantPlacement,
  type CanvasBounds,
  canvasBounds,
  agentNoteKey,
  type CanvasMedia,
  type CanvasNode,
  type PreviewFrame,
  type CanvasPoint,
  type CanvasPlacement,
  type CanvasRow,
  canvasRows,
  type CanvasSize,
  type CanvasVisual,
  fitMediaSize,
  isDrawing,
  canResizePage,
  layoutCanvas,
  nodesTouching,
  visualVersion,
  withoutRemoved,
  commentItemIds,
} from "./canvasRows";
import {
  type CanvasHistory,
  canvasHistory,
  freshVisuals,
  type ShownBefore,
  shownKey,
} from "./canvasArrival";
import { useWholeThreadHistory } from "./canvasChanges";
import { duplicablePath } from "./canvasCopies";
import { duplicatePageFile } from "./duplicatePage";
import {
  useCanvasCopies,
  useMovedCanvasItems,
  useRemovedCanvasItems,
  useResolvedCanvasComments,
  useThreadViewStore,
} from "./threadViewStore";

/** screen = world × z + (x, y) */
interface Camera {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const MIN_ZOOM = 0.01;
const MAX_ZOOM = 8;
const FIT_PADDING = 48;
/** Room for the buttons above the canvas when it is fitted. */
const FIT_TOP_INSET = 36;
/** A mouse wheel notch zooms about 10%; a trackpad pinch sends many small deltas. */
const MAX_ZOOM_DELTA = 10;
/** A page smaller than this on screen shows its name instead of running live. */
const LIVE_PAGE_MIN_SCREEN_WIDTH = 96;
/** As in relate-canvas: a name hides once the room above its item is under 5 px on screen. */
const LABEL_FADE_SCREEN_PX = 5;
/**
 * A frame's name keeps its size on screen; a row's title zooms with the canvas. Zoomed out, the
 * names would run into the title, which is too small to read by then, so it hides.
 */
const FRAME_NAME_SCREEN_PX = 22;
/** Screen px a press must travel before it moves an item rather than clicking it. */
const DRAG_THRESHOLD = 3;
/** Where the pin of a comment on several frames sits on the first, in screen px from its corner. */
const GROUP_PIN_INSET = { x: 6, y: 30 };
/** Reply text in a note reads at chat size × this, as notes do in relate-canvas. */
const NOTE_TEXT_ZOOM = 2;
const NOTE_PADDING = { x: 24, y: 20 };

const NO_ANCHORS: ReadonlyArray<PageAnchor> = [];
const NO_PINS: ReadonlyArray<CanvasCommentPin> = [];
const NO_MARKS: ReadonlyArray<CanvasMark> = [];
const NO_RESOLVED: Readonly<Record<string, true>> = {};

/** How many threads keep where their canvas was left; the oldest is forgotten first. */
const REMEMBERED_THREADS = 50;

interface RememberedView {
  readonly camera: Camera | null;
  /** What the canvas showed when it was last open; later visuals are pointed out. */
  readonly known?: ShownBefore;
  /** Sizes measured last time, so reopening does not shift items while they load. */
  readonly sizes?: ReadonlyMap<string, CanvasSize>;
}

/**
 * Where each thread's canvas was left, so a trip to Chat and back keeps the view.
 * Device state for this tab only: a reload starts from the fit again.
 */
const rememberedViews = new Map<string, RememberedView>();

function rememberView(threadId: string, update: (view: RememberedView) => RememberedView) {
  const view = rememberedViews.get(threadId) ?? { camera: null };
  rememberedViews.delete(threadId);
  rememberedViews.set(threadId, update(view));
  for (const oldest of rememberedViews.keys()) {
    if (rememberedViews.size <= REMEMBERED_THREADS) break;
    rememberedViews.delete(oldest);
  }
}

/** What a page drew when it last ran: its box, its colour and the blocks it is made of. */
interface PageSketch {
  readonly box: PageBox;
  readonly color: string | null;
  readonly blocks: ReadonlyArray<PageBlock>;
}

/** How many pages keep their sketch; the one drawn longest ago is forgotten first. */
const REMEMBERED_SKETCHES = 300;

/**
 * Each page's sketch, by its frame, so a page that stops running (zoomed out, or the canvas
 * closed) still shows its shapes and colours, and one that starts again shows them as it loads.
 * Device state for this tab only, as `rememberedViews` is.
 */
const pageSketches = new Map<string, PageSketch>();

function rememberSketch(key: string, sketch: PageSketch) {
  pageSketches.delete(key);
  pageSketches.set(key, sketch);
  for (const oldest of pageSketches.keys()) {
    if (pageSketches.size <= REMEMBERED_SKETCHES) break;
    pageSketches.delete(oldest);
  }
}

function clampZoom(z: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

function fitCamera(bounds: CanvasBounds | null, viewport: CanvasSize, bottomInset: number): Camera {
  if (bounds === null || viewport.w === 0 || viewport.h === 0) return { x: 0, y: 0, z: 1 };
  const availableW = Math.max(1, viewport.w - FIT_PADDING * 2);
  const availableH = Math.max(1, viewport.h - FIT_PADDING * 2 - FIT_TOP_INSET - bottomInset);
  const z = clampZoom(Math.min(availableW / bounds.w, availableH / bounds.h, 1));
  return {
    x: FIT_PADDING + (availableW - bounds.w * z) / 2 - bounds.x * z,
    y: FIT_PADDING + FIT_TOP_INSET + (availableH - bounds.h * z) / 2 - bounds.y * z,
    z,
  };
}

function zoomAround(camera: Camera, factor: number, screenX: number, screenY: number): Camera {
  const z = clampZoom(camera.z * factor);
  const worldX = (screenX - camera.x) / camera.z;
  const worldY = (screenY - camera.y) / camera.z;
  return { x: screenX - worldX * z, y: screenY - worldY * z, z };
}

/**
 * A page starts within this share of the view around it, and stops only once past the wider
 * margin or below the smaller width: each start is a new frame process, so a pan or zoom that
 * crosses the edge back and forth must not restart it.
 */
const LIVE_MARGIN = 0.5;
const KEEP_MARGIN = 1.5;
const KEEP_PAGE_MIN_SCREEN_WIDTH = 64;
/** Pages kept running out of view, the latest seen first, so a look back does not reload them. */
const KEPT_OUT_OF_VIEW = 6;
/** The view counts as moving until this long after its last wheel event. */
const GESTURE_SETTLE_MS = 150;
/**
 * A zoom that drops this many frames shows pages by their colours while the view zooms, from then
 * on. Each zoom step makes every sandboxed page redraw at the new scale in its own process, and
 * no hint keeps its old pixels (`will-change`, a compositor animation or a view-transition
 * snapshot do not); a fast device keeps up, a slower one or a heavy page does not.
 */
const ZOOM_DROPPED_FRAMES = 3;
/**
 * Pages stand in only once a zoom runs on (a pinch, a spun wheel), not for one wheel notch, and
 * stay so through a short pause in it, so they do not flash between their two looks.
 */
const ZOOM_STEPS_BEFORE_STAND_INS = 3;
const ZOOM_STAND_IN_SETTLE_MS = 300;
/**
 * Stand-ins hold for the pages that dropped the frames, and for this long: then the next zoom
 * measures again, so lighter pages, or a device that is less busy, zoom live again.
 */
const STAND_INS_RECHECK_MS = 60_000;

/**
 * Whether an item is large enough on screen to run (a page or render loads) rather than show its
 * name. A page loads at the zoom a full-width page would: its frame is the size it measured, so a
 * frame that came out too small still loads and measures again, rather than staying too small.
 */
function isBigEnough(node: CanvasNode, camera: Camera, wasLive: boolean): boolean {
  const width =
    node.kind === "visual" && node.visual.kind === "page"
      ? Math.max(node.w, PAGE_VIEWPORT_WIDTH, node.viewport ? 0 : node.h)
      : node.w;
  return width * camera.z >= (wasLive ? KEEP_PAGE_MIN_SCREEN_WIDTH : LIVE_PAGE_MIN_SCREEN_WIDTH);
}

/**
 * The items that run, the latest seen last: those in or near the view, and a few seen before
 * it moved away from them. The caller keeps the last list while the view moves.
 */
function liveItems(
  nodes: ReadonlyArray<CanvasNode>,
  camera: Camera,
  viewport: CanvasSize,
  previous: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const wasLive = new Set(previous);
  const bigEnough = new Set<string>();
  const near: Array<string> = [];
  for (const node of nodes) {
    const was = wasLive.has(node.id);
    if (!isBigEnough(node, camera, was)) continue;
    bigEnough.add(node.id);
    if (isNearScreen(node, camera, viewport, was ? KEEP_MARGIN : LIVE_MARGIN)) near.push(node.id);
  }
  const nearSet = new Set(near);
  const away = previous
    .filter((id) => bigEnough.has(id) && !nearSet.has(id))
    .slice(-KEPT_OUT_OF_VIEW);
  const next = [...away, ...near];
  return next.length === previous.length && next.every((id, index) => previous[index] === id)
    ? previous
    : next;
}

function isOnScreen(node: CanvasNode, camera: Camera, viewport: CanvasSize): boolean {
  return isNearScreen(node, camera, viewport, 0);
}

function isNearScreen(
  node: CanvasNode,
  camera: Camera,
  viewport: CanvasSize,
  margin: number,
): boolean {
  const left = node.x * camera.z + camera.x;
  const top = node.y * camera.z + camera.y;
  const marginX = viewport.w * margin;
  const marginY = viewport.h * margin;
  return (
    left < viewport.w + marginX &&
    top < viewport.h + marginY &&
    left + node.w * camera.z > -marginX &&
    top + node.h * camera.z > -marginY
  );
}

/** Each item as an earlier render had it while it is the same, so an unchanged frame skips. */
function useSteadyNodes(nodes: ReadonlyArray<CanvasNode>): ReadonlyArray<CanvasNode> {
  const [kept, setKept] = useState(nodes);
  const steady = reuseUnchanged(kept, nodes);
  if (steady !== kept) setKept(steady);
  return steady;
}

function reuseUnchanged(
  previous: ReadonlyArray<CanvasNode>,
  next: ReadonlyArray<CanvasNode>,
): ReadonlyArray<CanvasNode> {
  const byId = new Map(previous.map((node) => [node.id, node]));
  let same = previous.length === next.length;
  const reused = next.map((node, index) => {
    const before = byId.get(node.id);
    const kept = before !== undefined && sameNode(before, node) ? before : node;
    if (kept !== previous[index]) same = false;
    return kept;
  });
  return same ? previous : reused;
}

function sameNode(a: CanvasNode, b: CanvasNode): boolean {
  if (a.kind !== b.kind || a.id !== b.id) return false;
  if (a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h) return false;
  if (a.kind === "visual" && b.kind === "visual" && Boolean(a.viewport) !== Boolean(b.viewport))
    return false;
  if (a.kind === "title" && b.kind === "title") return a.text === b.text;
  if (a.kind === "note" && b.kind === "note")
    return a.note === b.note || (a.note.itemId === b.note.itemId && a.note.text === b.note.text);
  // Avoid serializing megabytes of offline page markup when the board moves.
  if (
    a.kind === "visual" &&
    b.kind === "visual" &&
    a.visual.kind === "page" &&
    b.visual.kind === "page" &&
    a.visual.resource._tag === "preview"
  ) {
    return a.visual.resource === b.visual.resource && a.visual.title === b.visual.title;
  }
  const before = nodeContent(a);
  const after = nodeContent(b);
  return before === after || JSON.stringify(before) === JSON.stringify(after);
}

function nodeContent(node: CanvasNode) {
  return node.kind === "title" ? node.text : node.kind === "note" ? node.note : node.visual;
}

function samePoint(a: CanvasPoint | null | undefined, b: CanvasPoint | null | undefined): boolean {
  if (a === b) return true;
  return Boolean(a && b && a.x === b.x && a.y === b.y);
}

function samePageBox(a: PageBox | null | undefined, b: PageBox | null | undefined): boolean {
  if (a === b) return true;
  return Boolean(a && b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);
}

function samePageLayout(a: CanvasPageLayout | undefined, b: CanvasPageLayout): boolean {
  if (a === b) return true;
  if (!a || !samePageBox(a.frame, b.frame)) return false;
  const aKeys = Object.keys(a.anchors);
  const bKeys = Object.keys(b.anchors);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => key in b.anchors && samePoint(a.anchors[key], b.anchors[key]));
}

function sameMark(a: CanvasMark, b: CanvasMark): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  if (a.kind === "spot" && b.kind === "spot") return samePoint(a.at, b.at);
  return (
    a.kind === "area" &&
    b.kind === "area" &&
    a.area.x === b.area.x &&
    a.area.y === b.area.y &&
    a.area.w === b.area.w &&
    a.area.h === b.area.h
  );
}

function sameMarks(a: ReadonlyArray<CanvasMark>, b: ReadonlyArray<CanvasMark>): boolean {
  return a === b || (a.length === b.length && a.every((mark, index) => sameMark(mark, b[index]!)));
}

function sameAnchors(a: ReadonlyArray<PageAnchor>, b: ReadonlyArray<PageAnchor>): boolean {
  return (
    a === b ||
    (a.length === b.length &&
      a.every(
        (anchor, index) => anchor.selector === b[index]!.selector && anchor.text === b[index]!.text,
      ))
  );
}

// Only the marker uses this cache. The open conversation reads the full, current pin.
function sameCommentPin(a: CanvasCommentPin, b: CanvasCommentPin): boolean {
  return (
    a === b ||
    (a.annotationId === b.annotationId &&
      a.number === b.number &&
      a.status === b.status &&
      a.kind === b.kind &&
      a.comment === b.comment &&
      samePoint(a.at, b.at) &&
      sameMarks(a.marks, b.marks))
  );
}

function samePinList(
  a: ReadonlyArray<CanvasCommentPin>,
  b: ReadonlyArray<CanvasCommentPin>,
): boolean {
  return (
    a === b || (a.length === b.length && a.every((pin, index) => sameCommentPin(pin, b[index]!)))
  );
}

/** Reuses unchanged per-node arrays so updating one frame never invalidates its siblings. */
function reuseRecordValues<T>(
  previous: Readonly<Record<string, T>>,
  next: Readonly<Record<string, T>>,
  same: (a: T, b: T) => boolean,
): Readonly<Record<string, T>> {
  const prevKeys = Object.keys(previous);
  const nextKeys = Object.keys(next);
  let allSame = prevKeys.length === nextKeys.length;
  const merged: Record<string, T> = {};
  for (const key of nextKeys) {
    const value = next[key]!;
    if (key in previous && same(previous[key]!, value)) {
      merged[key] = previous[key]!;
    } else {
      merged[key] = value;
      allSame = false;
    }
  }
  return allSame ? previous : merged;
}

function useSteadyRecord<T>(
  next: Readonly<Record<string, T>>,
  same: (a: T, b: T) => boolean,
): Readonly<Record<string, T>> {
  const [kept, setKept] = useState(next);
  const steady = reuseRecordValues(kept, next, same);
  if (steady !== kept) setKept(steady);
  return steady;
}

function useSteadyPoint(next: CanvasPoint | null): CanvasPoint | null {
  const [kept, setKept] = useState(next);
  if (samePoint(kept, next)) return kept;
  setKept(next);
  return next;
}

/**
 * Resolves pins and page anchors per node outside BoardCanvas's camera loop so pan and zoom
 * skip map construction and per-node props stay referentially stable across sibling frames.
 */
function useBoardPins(input: {
  readonly nodes: ReadonlyArray<CanvasNode>;
  readonly pins: ReadonlyArray<CanvasCommentPin>;
  readonly resolved: Readonly<Record<string, true>>;
  readonly showResolved: boolean;
  readonly previewRow: CanvasRow | null;
  readonly pageLayouts: Readonly<Record<string, CanvasPageLayout>>;
  readonly openPinId: string | null;
}) {
  const { nodes, pins, resolved, showResolved, previewRow, pageLayouts, openPinId } = input;
  const shownPins = pins.filter((pin) => showResolved || !resolved[pin.annotationId]);
  const pinOwners = new Map(
    nodes.flatMap((node) =>
      node.kind === "visual"
        ? [node.id, ...commentItemIds(node.visual)].map((id) => [id, node.id] as const)
        : [],
    ),
  );
  const recovered = new Map<string, string>();
  if (previewRow) {
    for (const pin of shownPins) {
      if (pinOwners.has(pin.itemId)) continue;
      const id = previewForPin(pin, previewRow.visuals);
      if (id) recovered.set(pin.annotationId, id);
    }
  }
  const pinNodeId = (pin: CanvasCommentPin) =>
    recovered.get(pin.annotationId) ?? pinOwners.get(pin.itemId) ?? pin.itemId;
  const placedPins = shownPins.flatMap((pin) => {
    const layout = pageLayouts[pinNodeId(pin)];
    if (recovered.has(pin.annotationId) && pin.anchor) {
      const corner = layout?.anchors[pin.anchor.selector];
      if (!corner || !layout) return [];
      return [{ ...pin, at: { x: corner.x / layout.frame.w, y: corner.y / layout.frame.h } }];
    }
    const placed = layout === undefined ? pin : placeOnPage(pin, layout);
    const { x, y } = placed.at;
    if (x < 0 || x > 1 || y < 0 || y > 1) return [];
    return [placed];
  });
  const pinGroups: Record<string, CanvasCommentPin[]> = {};
  for (const pin of placedPins) {
    const owner = pinNodeId(pin);
    const list = pinGroups[owner];
    if (list) list.push(pin);
    else pinGroups[owner] = [pin];
  }
  const anchorSets: Record<string, Record<string, PageAnchor>> = {};
  for (const pin of shownPins) {
    if (pin.anchor === null || (!pin.page?.anchor && !recovered.has(pin.annotationId))) continue;
    const owner = pinNodeId(pin);
    const bySelector = anchorSets[owner];
    if (bySelector) bySelector[pin.anchor.selector] = pin.anchor;
    else anchorSets[owner] = { [pin.anchor.selector]: pin.anchor };
  }
  const anchorGroups: Record<string, ReadonlyArray<PageAnchor>> = {};
  for (const [id, bySelector] of Object.entries(anchorSets)) {
    anchorGroups[id] = Object.values(bySelector);
  }
  const openPin =
    openPinId === null ? null : (placedPins.find((pin) => pin.annotationId === openPinId) ?? null);
  const openPinOwnerId = openPin === null ? null : pinNodeId(openPin);
  const pinsOn = useSteadyRecord(pinGroups, samePinList);
  const anchorsOn = useSteadyRecord(anchorGroups, sameAnchors);
  return { pinOwners, pinsOn, anchorsOn, openPin, openPinOwnerId };
}

function sameSize(a: CanvasSize | undefined, b: CanvasSize): boolean {
  return a !== undefined && Math.abs(a.w - b.w) < 2 && Math.abs(a.h - b.h) < 2;
}

// The preview tab owns unsent notes. Do not keep detached windows alive or persist page data.
export interface CanvasNotebook {
  readonly comments: Map<string, CommentDraft>;
  readonly replies: Map<string, string>;
}

interface BoardViewProps {
  readonly previewRow: CanvasRow | null;
  readonly livePreviewId: string | null;
  readonly onOpenPreview: () => void;
  readonly notebook: CanvasNotebook;
  readonly onPin: (() => void) | undefined;
  readonly onRemovePreview: (ids: ReadonlySet<string>) => void;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** The thread's folder: its own worktree, or the project's checkout. */
  readonly workspaceRoot: string | null;
  /** A draft has no chat yet, so its canvas is empty. */
  readonly draft: boolean;
  /** Changes whenever the thread's workspace may have; pages and images re-read then. */
  readonly workspaceRevision: string | null;
  /** Height the floating composer covers at the bottom, kept clear when fitting. */
  readonly bottomInset: number;
  /** Sends a comment on a canvas item now, with what the message box holds. */
  readonly onSendComment: (annotation: PreviewAnnotationPayload) => void;
  /** The run the agent is working on, if any: comments sent in it are being worked on. */
  readonly activeRunId: string | null;
}

/** A place a comment being written points at, and what its page found there. */
interface DraftPlace {
  readonly mark: CanvasMark;
  /** The page's answer to this place carries it. */
  readonly requestId: string;
  readonly elements: ReadonlyArray<PickedPageElement>;
  readonly pageRect: PageBox | null;
}

/** A comment being written, at its pin: the first of its places. */
interface CommentDraft {
  readonly itemId: string;
  /** For a comment on several frames as a whole, the frames after the first. */
  readonly others: ReadonlyArray<string>;
  /** The page's frame, asked for the elements at its places. */
  readonly frame: Window | null;
  /** The part of the page its frame showed, in the page's px, so its pin follows the page. */
  readonly pageFrame: PageBox | null;
  readonly places: ReadonlyArray<DraftPlace>;
  /** The words it is on, when it was made from selected text. */
  readonly quote: string | null;
  readonly kind: CanvasCommentKind;
  readonly text: string;
}

function randomId(): string {
  return randomUUID().slice(0, 8);
}

const draftId = (draft: CommentDraft) => draft.places[0]!.requestId;

/** Words selected in a page in use, offered for a comment. */
interface SelectedWords {
  readonly nodeId: string;
  readonly frame: Window;
  readonly selection: PageSelection;
  /** The words' box on their item, as shares of its size. */
  readonly area: CanvasArea;
  /** Where the offer goes, on the canvas. */
  readonly left: number;
  readonly top: number;
}

/** An item's box on screen. */
interface ItemBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** The offer to comment on selected words, about this size on screen. */
const SELECTION_OFFER_WIDTH = 104;
const SELECTION_OFFER_HEIGHT = 30;
/** A frame's label row on screen, which a selection's Comment button sits above. */
const SELECTION_LABEL_HEIGHT = 24;

function clampShare(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** A box on screen as shares of an item's box on screen. */
function areaOn(
  item: ItemBox,
  box: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  },
): CanvasArea {
  const x = clampShare((box.left - item.left) / item.width);
  const y = clampShare((box.top - item.top) / item.height);
  return {
    x,
    y,
    w: clampShare((box.right - item.left) / item.width) - x,
    h: clampShare((box.bottom - item.top) / item.height) - y,
  };
}

/**
 * A thread's Canvas view: another view of its chat. Each request whose replies showed pages,
 * images or videos is a row of them, with the agent's answer beside them.
 */
// Memoized: the chat re-renders as the agent streams, and the canvas has nothing to redo then.
export const BoardView = memo(function BoardView(props: BoardViewProps) {
  // Hooks first: React Compiler caches no value that is used on both sides of a hook call.
  const readRef: ScopedThreadRef = { environmentId: props.environmentId, threadId: props.threadId };
  const items = useThreadVisibleTurnItems(props.draft ? null : readRef);
  useWholeThreadHistory(props.draft ? null : readRef);
  const copies = useCanvasCopies(readRef);
  const removed = useRemovedCanvasItems(readRef);
  const queued = useComposerPreviewAnnotations(readRef);
  const threadRef = readRef;
  const allRows = [
    ...(props.previewRow ? [props.previewRow] : []),
    ...canvasRows(items, {
      threadId: props.threadId,
      workspaceRoot: props.workspaceRoot,
      copies,
    }),
  ];
  const history = canvasHistory(items, copies);
  const rows = withoutRemoved(allRows, removed);
  const removedCount = countVisuals(allRows) - countVisuals(rows);
  const pins = canvasCommentPins(items, queued, props.activeRunId);

  return (
    <div data-board-view className="absolute inset-0 z-10 flex flex-col bg-background">
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/40 motion-safe:transition-opacity motion-safe:duration-150 motion-safe:starting:opacity-0">
        {rows.length === 0 && removedCount > 0 ? (
          <CanvasCleared threadRef={threadRef} count={removedCount} />
        ) : rows.length === 0 ? (
          <CanvasEmpty threadId={scopedThreadKey(threadRef)} newest={history.newest} />
        ) : (
          <BoardCanvas
            key={props.threadId}
            {...props}
            threadRef={threadRef}
            rows={rows}
            pins={pins}
            removedCount={removedCount}
            history={history}
          />
        )}
      </div>
    </div>
  );
});

function countVisuals(rows: ReadonlyArray<CanvasRow>): number {
  return rows.reduce((count, row) => count + row.visuals.length, 0);
}

/** Everything was taken off the canvas: the chat and the files still have it. */
function CanvasCleared(props: { readonly threadRef: ScopedThreadRef; readonly count: number }) {
  const restoreItems = useThreadViewStore((state) => state.restoreItems);
  return (
    <div className="flex flex-1 items-center justify-center p-6 pb-40">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FrameIcon />
          </EmptyMedia>
          <EmptyTitle>
            <T>Canvas cleared</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>
              The pages are still in the chat and in their files. New ones the agent shows appear
              here.
            </T>
          </EmptyDescription>
        </EmptyHeader>
        <Button variant="outline" size="sm" onClick={() => restoreItems(props.threadRef)}>
          <Undo2Icon />
          <T>
            Bring back <Var>{props.count}</Var>
          </T>
        </Button>
      </Empty>
    </div>
  );
}

function CanvasEmpty(props: { readonly threadId: string; readonly newest: number | null }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records outside React that this canvas was seen empty, so the first visuals to arrive are pointed out; not before the chat has loaded
  useEffect(() => {
    if (props.newest === null) return;
    const newest = props.newest;
    rememberView(props.threadId, (view) => ({ ...view, known: { keys: new Set(), newest } }));
  }, [props.threadId, props.newest]);
  return (
    <div className="flex flex-1 items-center justify-center p-6 pb-40">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FrameIcon />
          </EmptyMedia>
          <EmptyTitle>
            <T>Nothing to see yet</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>
              Pages, images and videos the agent shows in this chat appear here, one row for each
              request.
            </T>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}

/** Items being moved together: the one pressed, or every selected item with it. */
interface Drag {
  readonly ids: ReadonlyArray<string>;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly from: Readonly<Record<string, CanvasPlacement>>;
  readonly view: Camera;
  readonly resize: CanvasSize | null;
  /** How far they have moved, in canvas px. */
  readonly by: CanvasPoint;
  readonly moved: boolean;
  /** Pressed in a selection of several: a click without moving selects just this one. */
  readonly narrowTo: string | null;
}

const MIN_VIEWPORT_WIDTH = 240;
const MAX_VIEWPORT_WIDTH = 3840;

function resizedViewport(size: CanvasSize, by: CanvasPoint): CanvasSize {
  return {
    w: Math.min(MAX_VIEWPORT_WIDTH, Math.max(MIN_VIEWPORT_WIDTH, Math.round(size.w + by.x))),
    h: Math.min(PAGE_MAX_HEIGHT, Math.max(160, Math.round(size.h + by.y))),
  };
}

function draggedTo(drag: Drag): Record<string, CanvasPlacement> {
  if (drag.resize) {
    const id = drag.ids[0]!;
    const start = drag.from[id]!;
    return { [id]: { ...start, viewport: resizedViewport(drag.resize, drag.by) } };
  }
  return Object.fromEntries(
    drag.ids.map((id) => [
      id,
      { ...drag.from[id]!, x: drag.from[id]!.x + drag.by.x, y: drag.from[id]!.y + drag.by.y },
    ]),
  );
}

/** A single gesture can start on the canvas or on a design and cross their boundary. */
interface Marquee {
  readonly itemId: string | null;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly x: number;
  readonly y: number;
  /** The canvas element's corner on screen when it began. */
  readonly originX: number;
  readonly originY: number;
  readonly moved: boolean;
  /** Shift was held: what it touches joins the selection there was. */
  readonly add: boolean;
  readonly tool: CanvasTool;
}

function updateMarquee(box: Marquee, event: ReactPointerEvent<HTMLDivElement>): Marquee {
  const x = event.clientX - box.originX;
  const y = event.clientY - box.originY;
  const moved = Math.hypot(x - box.startX, y - box.startY) >= DRAG_THRESHOLD;
  return { ...box, x, y, moved };
}

function BoardCanvas(
  props: BoardViewProps & {
    readonly threadRef: ScopedThreadRef;
    readonly rows: ReadonlyArray<CanvasRow>;
    readonly pins: ReadonlyArray<CanvasCommentPin>;
    /** Visuals taken off this canvas, which "Bring back" restores. */
    readonly removedCount: number;
    readonly history: CanvasHistory;
  },
) {
  const gt = useGT();
  const messages = useMessages();
  const addPreviewAnnotation = useComposerDraftStore((store) => store.addPreviewAnnotation);
  const removePreviewAnnotation = useComposerDraftStore((store) => store.removePreviewAnnotation);
  const [tool, setTool] = useState<CanvasTool>("move");
  const [commentDraft, setCommentDraft] = useState<CommentDraft | null>(null);
  const [parked, setParked] = useState(() => [...props.notebook.comments.values()]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the preview tab retains unsent text across board unmounts, outside React
  useLayoutEffect(() => {
    const saved = props.notebook.comments;
    saved.clear();
    for (const draft of parked) saved.set(draftId(draft), draft);
    if (commentDraft?.text.trim())
      saved.set(draftId(commentDraft), { ...commentDraft, frame: null });
  }, [parked, commentDraft, props.notebook]);
  const minimizeDraft = () => {
    if (!commentDraft) return;
    if (commentDraft.text.trim())
      setParked((previous) => [...previous, { ...commentDraft, frame: null }]);
    if (commentDraft.frame) clearPagePick(commentDraft.frame);
    setCommentDraft(null);
  };
  const [pausedId, setPausedId] = useState<string | null>(null);
  /** Where each page is now, as it reports it: its comments' pins are placed from it. */
  const [pageLayouts, setPageLayouts] = useState<Readonly<Record<string, CanvasPageLayout>>>({});
  const takeLayout = (id: string, layout: CanvasPageLayout) =>
    setPageLayouts((layouts) =>
      samePageLayout(layouts[id], layout) ? layouts : { ...layouts, [id]: layout },
    );
  const [openPinId, setOpenPinId] = useState<string | null>(null);
  const resolved = useResolvedCanvasComments(props.threadRef);
  const setCommentResolved = useThreadViewStore((state) => state.setCommentResolved);
  /** Resolved comments are hidden until asked for. */
  const [showResolved, setShowResolved] = useState(false);
  const resolvedCount = props.pins.filter((pin) => resolved[pin.annotationId]).length;
  const threadId = scopedThreadKey(props.threadRef);
  const moved = useMovedCanvasItems(props.threadRef);
  const moveItem = useThreadViewStore((state) => state.moveItem);
  const resetLayout = useThreadViewStore((state) => state.resetLayout);
  const [sizes, setSizes] = useState<ReadonlyMap<string, CanvasSize>>(
    () => rememberedViews.get(threadId)?.sizes ?? new Map(),
  );
  const measure = (id: string, size: CanvasSize) => {
    // Against the latest size, not this render's: a page can report twice before it redraws.
    setSizes((previous) => {
      if (sameSize(previous.get(id), size)) return previous;
      const next = new Map(previous);
      next.set(id, size);
      return next;
    });
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps measured sizes outside React, so reopening the canvas lays items out at their size at once
  useEffect(() => {
    rememberView(threadId, (view) => ({ ...view, sizes }));
  }, [threadId, sizes]);

  const [drag, setDrag] = useState<Drag | null>(null);
  const moveItems = useThreadViewStore((state) => state.moveItems);
  /** What the move tool picked out, to move or comment on together. */
  const [selection, setSelection] = useState<ReadonlyArray<string>>([]);
  const [marquee, setMarquee] = useState<Marquee | null>(null);
  /** Space is held: a drag on the canvas moves the view, as in design tools. */
  const [spaceHeld, setSpaceHeld] = useState(false);
  const textEdits = useThreadViewStore((s) => s.notesByThreadKey[scopedThreadKey(props.threadRef)]);
  const nodes = useSteadyNodes(
    layoutCanvas(
      props.rows,
      sizes,
      drag === null || !drag.moved ? moved : { ...moved, ...draggedTo(drag) },
      textEdits,
    ),
  );
  const bounds = canvasBounds(nodes);
  // Moved items are drawn over the rest, the latest moved on top. Stacked by z-index, not by
  // order in the DOM: moving an iframe in the DOM reloads its page.
  const movedOrder = Object.keys(moved);
  const layerOf = (id: string) =>
    drag?.moved && drag.ids.includes(id) ? movedOrder.length + 1 : movedOrder.indexOf(id) + 1;

  const [viewportElement, setViewportElement] = useState<HTMLDivElement | null>(null);
  const [boardVisible, setBoardVisible] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stop playback in hidden tabs and collapsed panels
  useEffect(() => {
    if (!viewportElement) return;
    const doc = viewportElement.ownerDocument;
    let visible = false;
    const update = () => setBoardVisible(visible && !doc.hidden);
    const observer = new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting);
      update();
    });
    observer.observe(viewportElement);
    doc.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      doc.removeEventListener("visibilitychange", update);
    };
  }, [viewportElement]);
  const [viewport, setViewport] = useState<CanvasSize>({ w: 0, h: 0 });
  /** Null until the user moves the view: until then it follows the fit. */
  const [movedCamera, setMovedCamera] = useState<Camera | null>(() => {
    const previous = rememberedViews.get(threadId);
    // A newly pinned comparison should start with both versions visible.
    if (
      props.previewRow?.visuals.some(
        (v) => !previous?.known?.keys.has(shownKey({ id: v.id, version: "" })),
      )
    )
      return null;
    return previous?.camera ?? null;
  });
  /** Wheel events between frames build on the view they aim at, not on the last render's. */
  const aimedCamera = useRef<Camera | null>(movedCamera);
  const cameraFrame = useRef(0);
  const settleTimer = useRef(0);
  const wheelOrigin = useRef<{ readonly left: number; readonly top: number } | null>(null);
  /** Wheel gestures are under way: pages neither start nor stop, and the layer is kept. */
  const [wheeling, setWheeling] = useState(false);
  /** A zoom gesture has run on long enough for pages to stand in. */
  const [zooming, setZooming] = useState(false);
  const zoomSteps = useRef(0);
  /** The running pages that dropped frames as the view zoomed: they stand in while it zooms. */
  const [standInsFor, setStandInsFor] = useState<ReadonlyArray<string> | null>(null);
  const standInsExpired = useRef(false);
  const standInsTimer = useRef(0);
  const zoomWatch = useRef<{ last: number; best: number; dropped: number } | null>(null);
  // Auto-fit must never chase an item that is moving under the pointer.
  const camera = drag?.view ?? movedCamera ?? fitCamera(bounds, viewport, props.bottomInset);
  const moveCamera = (next: Camera | null) => {
    aimedCamera.current = next;
    setMovedCamera(next);
    rememberView(threadId, (view) => ({ ...view, camera: next }));
  };

  const zoomAnimation = useRef<{ frame: number; target: Camera } | null>(null);
  const [zoomAnimating, setZoomAnimating] = useState(false);
  const stopAnimation = () => {
    if (zoomAnimation.current) {
      cancelAnimationFrame(zoomAnimation.current.frame);
      zoomAnimation.current = null;
      setZoomAnimating(false);
    }
  };
  const stepZoom = (factor: number | null) => {
    const target =
      factor === null
        ? fitCamera(bounds, viewport, props.bottomInset)
        : zoomAround(
            zoomAnimation.current?.target ?? camera,
            factor,
            viewport.w / 2,
            (viewport.h - props.bottomInset) / 2,
          );
    stopAnimation();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      moveCamera(factor === null ? null : target);
      return;
    }
    setZoomAnimating(true);
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, Math.max(0, (now - start) / 160));
      if (progress === 1) {
        zoomAnimation.current = null;
        setZoomAnimating(false);
        moveCamera(factor === null ? null : target);
        return;
      }
      const t = 1 - (1 - progress) ** 3;
      moveCamera({
        x: camera.x + (target.x - camera.x) * t,
        y: camera.y + (target.y - camera.y) * t,
        z: camera.z + (target.z - camera.z) * t,
      });
      zoomAnimation.current = { frame: requestAnimationFrame(tick), target };
    };
    zoomAnimation.current = { frame: requestAnimationFrame(tick), target };
  };

  // Each visual at its version, so an item the agent changed arrives again, where it is.
  const shown = nodes.flatMap((node) =>
    node.kind === "visual" ? [{ id: node.id, version: node.visual.version ?? "" }] : [],
  );
  const visualIds = shown.map(shownKey).join("\n");
  const newest = props.history.newest;
  // The latest arrival: what the chat showed while the canvas was closed, then each new visual.
  const [arrival, setArrival] = useState(() => {
    const known = rememberedViews.get(threadId)?.known;
    return {
      visualIds,
      newest,
      fresh: known === undefined ? new Set<string>() : freshVisuals(known, shown, props.history),
    };
  });
  if (arrival.visualIds !== visualIds) {
    const before = { keys: new Set(arrival.visualIds.split("\n")), newest: arrival.newest };
    setArrival({ visualIds, newest, fresh: freshVisuals(before, shown, props.history) });
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records what this open canvas has shown, outside React, so its next opening points out only what arrived since
  useEffect(() => {
    const keys = new Set(visualIds.split("\n"));
    rememberView(threadId, (view) => ({ ...view, known: { keys, newest } }));
  }, [threadId, visualIds, newest]);
  const freshNodes = nodes.filter((node) => arrival.fresh.has(node.id));
  const freshOffScreen = freshNodes.filter((node) => !isOnScreen(node, camera, viewport)).length;

  const [pan, setPan] = useState<{
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    readonly from: Camera;
  } | null>(null);
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const moving = wheeling || pan !== null || zoomAnimating;
  const [liveIds, setLiveIds] = useState<ReadonlyArray<string>>([]);
  const nextLiveIds = moving ? liveIds : liveItems(nodes, camera, viewport, liveIds);
  if (nextLiveIds !== liveIds) setLiveIds(nextLiveIds);
  const live = new Set(liveIds);
  // Still running, they are as heavy as when they dropped frames; more pages only weigh more.
  const zoomStandIns = standInsFor !== null && standInsFor.every((id) => live.has(id));

  /** Counts the frames a zoom gesture drops, until it settles or drops enough to switch. */
  const watchZoomFrames = () => {
    const watch = { last: 0, best: Number.POSITIVE_INFINITY, dropped: 0 };
    zoomWatch.current = watch;
    const tick = (time: number) => {
      if (zoomWatch.current !== watch) return;
      if (watch.last > 0) {
        const gap = time - watch.last;
        watch.best = Math.min(watch.best, gap);
        // Late against the display's own rate, which the shortest gap seen tells.
        if (gap > Math.max(watch.best * 1.75, 20)) watch.dropped += 1;
      }
      watch.last = time;
      if (watch.dropped >= ZOOM_DROPPED_FRAMES) {
        zoomWatch.current = null;
        setStandInsFor(liveIds);
        standInsExpired.current = false;
        window.clearTimeout(standInsTimer.current);
        standInsTimer.current = window.setTimeout(() => {
          standInsExpired.current = true;
        }, STAND_INS_RECHECK_MS);
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };

  // A trackpad sends several wheel events a frame: they add up, and the view moves once a frame.
  const onWheel = useEffectEvent((event: WheelEvent) => {
    stopAnimation();
    event.preventDefault();
    if (drag || marquee || pan) return;
    // Read once a gesture: a read after the zoom changed styles would force a layout.
    const origin =
      wheelOrigin.current ?? (event.currentTarget as HTMLElement).getBoundingClientRect();
    wheelOrigin.current = origin;
    const from = aimedCamera.current ?? camera;
    let next: Camera;
    if (event.ctrlKey || event.metaKey) {
      // Between gestures, never in one, so pages do not change their look mid-zoom.
      if (zoomSteps.current === 0 && standInsExpired.current) {
        standInsExpired.current = false;
        setStandInsFor(null);
      }
      zoomSteps.current += 1;
      if (zoomSteps.current >= ZOOM_STEPS_BEFORE_STAND_INS && !zooming) setZooming(true);
      if (!zoomStandIns && zoomWatch.current === null) watchZoomFrames();
      const delta = Math.max(-MAX_ZOOM_DELTA, Math.min(MAX_ZOOM_DELTA, event.deltaY));
      next = zoomAround(
        from,
        Math.exp(-delta * 0.01),
        event.clientX - origin.left,
        event.clientY - origin.top,
      );
    } else {
      next = { ...from, x: from.x - event.deltaX, y: from.y - event.deltaY };
    }
    aimedCamera.current = next;
    if (!wheeling) setWheeling(true);
    if (cameraFrame.current === 0) {
      cameraFrame.current = requestAnimationFrame(() => {
        cameraFrame.current = 0;
        if (aimedCamera.current !== null) moveCamera(aimedCamera.current);
      });
    }
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(
      () => {
        wheelOrigin.current = null;
        zoomWatch.current = null;
        zoomSteps.current = 0;
        setWheeling(false);
        setZooming(false);
      },
      zoomStandIns && zooming ? ZOOM_STAND_IN_SETTLE_MS : GESTURE_SETTLE_MS,
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the viewport's size, a DOM measurement, and takes non-passive wheel events React cannot register
  useEffect(() => {
    if (viewportElement === null) return;
    const listener = (event: WheelEvent) => onWheel(event);
    viewportElement.addEventListener("wheel", listener, { passive: false });
    const stopObserving = observeResize(viewportElement, (entries) => {
      const entry = entries.at(-1);
      if (entry) setViewport({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    return () => {
      viewportElement.removeEventListener("wheel", listener);
      stopObserving();
      if (zoomAnimation.current) cancelAnimationFrame(zoomAnimation.current.frame);
      cancelAnimationFrame(cameraFrame.current);
      cameraFrame.current = 0;
      window.clearTimeout(settleTimer.current);
      window.clearTimeout(standInsTimer.current);
      zoomWatch.current = null;
    };
  }, [viewportElement]);

  /** A box dragged out on the canvas, in canvas px. */
  const marqueeBox = (box: Marquee): CanvasBounds => {
    const left = (Math.min(box.startX, box.x) - camera.x) / camera.z;
    const top = (Math.min(box.startY, box.y) - camera.y) / camera.z;
    return {
      x: left,
      y: top,
      w: Math.abs(box.x - box.startX) / camera.z,
      h: Math.abs(box.y - box.startY) / camera.z,
    };
  };
  /** What a selection box picks out: what it touches, and with Shift what was selected. */
  const marqueeSelection = (box: Marquee): ReadonlyArray<string> => {
    const touched = nodesTouching(nodes, marqueeBox(box)).map((node) => node.id);
    return box.add ? [...new Set([...selection, ...touched])] : touched;
  };
  /** The frames a comment box touches: comments are on frames, not on titles or notes. */
  const marqueeFrames = (box: Marquee) => {
    const region = marqueeBox(box);
    const frames = nodesTouching(nodes, region).filter((node) => node.kind === "visual");
    // Drawing inside an overlapping design should not select the one behind it.
    const start = frames.find((frame) => frame.id === box.itemId);
    if (
      start &&
      region.x >= start.x &&
      region.y >= start.y &&
      region.x + region.w <= start.x + start.w &&
      region.y + region.h <= start.y + start.h
    ) {
      return [start];
    }
    return frames;
  };
  // While a box is dragged out, the selection is what it would pick.
  const selectedIds =
    marquee?.moved && marquee.tool === "move" ? marqueeSelection(marquee) : selection;
  const selectedNodes = nodes.filter((node) => selectedIds.includes(node.id));
  const selectedFrames = selectedNodes.filter((node) => node.kind === "visual");
  const focusId = activeNodeId ?? (selection.length === 1 ? selection[0] : null);
  const focused =
    focusId && boardVisible && tool === "move" && focusId !== pausedId
      ? nodes.find((node) => node.id === focusId)
      : null;
  const playingId = focused && isOnScreen(focused, camera, viewport) ? focused.id : null;
  if (pausedId !== null && pausedId !== focusId) setPausedId(null);

  /** A press on the empty canvas: a drag draws a box, or moves the view with Space held. */
  const startPress = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    if (activeNodeId !== null) setActiveNodeId(null);
    if (openPinId !== null) setOpenPinId(null);
    const item =
      tool === "comment" && event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-board-node]")
        : null;
    const panning = event.button === 1 || spaceHeld || (!item && event.pointerType === "touch");
    if (!panning) {
      if (tool !== "comment" || !event.shiftKey) minimizeDraft();
      if (item) {
        event.preventDefault();
        const frame = item.querySelector("iframe")?.contentWindow;
        if (frame) hoverPageElement(frame, -1, -1);
      }
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    // The middle button and a finger move the view too; a finger has no Space to hold.
    if (panning) {
      setPan({
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        from: camera,
      });
      return;
    }
    const origin = event.currentTarget.getBoundingClientRect();
    setMarquee({
      itemId: item?.dataset.boardNode ?? null,
      pointerId: event.pointerId,
      startX: event.clientX - origin.left,
      startY: event.clientY - origin.top,
      x: event.clientX - origin.left,
      y: event.clientY - origin.top,
      originX: origin.left,
      originY: origin.top,
      moved: false,
      add: event.shiftKey,
      tool,
    });
  };
  const movePress = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pan !== null && pan.pointerId === event.pointerId) {
      moveCamera({
        ...pan.from,
        x: pan.from.x + event.clientX - pan.startX,
        y: pan.from.y + event.clientY - pan.startY,
      });
      return;
    }
    if (marquee === null || marquee.pointerId !== event.pointerId) return;
    setMarquee(updateMarquee(marquee, event));
  };
  const endPress = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pan !== null && pan.pointerId === event.pointerId) {
      setPan(null);
      return;
    }
    if (marquee === null || marquee.pointerId !== event.pointerId) return;
    setMarquee(null);
    if (event.type === "pointercancel") return;
    // A quick release may land beyond the last pointermove.
    const box = updateMarquee(marquee, event);
    if (box.tool === "move") {
      if (box.moved) setSelection(marqueeSelection(box));
      else if (!box.add) setSelection([]);
      return;
    }
    const frames = box.moved ? marqueeFrames(box) : nodes.filter((node) => node.id === box.itemId);
    const first = frames[0];
    if (!first || first.kind !== "visual") return;
    const previous = box.add ? commentDraft : null;
    const ids = new Set(previous ? [previous.itemId, ...previous.others] : []);
    for (const frame of frames) ids.add(frame.id);
    if (ids.size > 1) {
      commentOnFrames([...ids], previous);
      return;
    }
    const item = event.currentTarget.querySelector<HTMLElement>(
      `[data-board-node="${CSS.escape(first.id)}"]`,
    );
    if (item) commentOnItem(first, item, box, previous);
  };

  const closeComment = () => {
    if (commentDraft?.frame) clearPagePick(commentDraft.frame);
    if (commentDraft !== null) {
      // Keeps the keys on the canvas: with nothing focused, typing goes to the message box.
      viewportElement?.focus({ preventScroll: true });
    }
    setCommentDraft(null);
  };
  const chooseTool = (next: CanvasTool) => {
    setActiveNodeId(null);
    if (next !== "comment") {
      minimizeDraft();
      for (const frame of viewportElement?.querySelectorAll("iframe") ?? []) {
        if (frame.contentWindow) hoverPageElement(frame.contentWindow, -1, -1);
      }
    }
    // The comment tool comments on what is pressed; a selection is the move tool's.
    else setSelection([]);
    setTool(next);
  };
  const commentOnItem = (
    node: CanvasNode,
    item: HTMLElement,
    box: Marquee,
    previous: CommentDraft | null,
  ) => {
    if (node.kind !== "visual") return;
    const rect = item.getBoundingClientRect();
    const iframe = node.visual.kind === "page" ? item.querySelector("iframe") : null;
    const frame = iframe?.contentWindow ?? null;
    const requestId = randomId();
    const add = previous !== null;
    const x = box.x + box.originX;
    const y = box.y + box.originY;
    const area = areaOn(rect, {
      left: Math.min(box.startX, box.x) + box.originX,
      top: Math.min(box.startY, box.y) + box.originY,
      right: Math.max(box.startX, box.x) + box.originX,
      bottom: Math.max(box.startY, box.y) + box.originY,
    });
    const mark: CanvasMark =
      box.moved && area.w > 0 && area.h > 0
        ? { kind: "area", area }
        : {
            kind: "spot",
            at: {
              x: clampShare((x - rect.left) / rect.width),
              y: clampShare((y - rect.top) / rect.height),
            },
          };
    let pageRect: PageBox | null = null;
    if (frame && iframe) {
      const bounds = iframe.getBoundingClientRect();
      const sx = iframe.offsetWidth / bounds.width;
      const sy = iframe.offsetHeight / bounds.height;
      if (mark.kind === "area") {
        pageRect = {
          x: (rect.left + area.x * rect.width - bounds.left) * sx,
          y: (rect.top + area.y * rect.height - bounds.top) * sy,
          w: area.w * rect.width * sx,
          h: area.h * rect.height * sy,
        };
        requestPageArea(frame, requestId, pageRect, add);
      } else {
        requestPagePick(
          frame,
          requestId,
          { x: (x - bounds.left) * sx, y: (y - bounds.top) * sy },
          add,
        );
      }
    }
    const place: DraftPlace = { mark, requestId, elements: [], pageRect };
    setCommentDraft({
      itemId: node.id,
      others: [],
      frame,
      pageFrame: frame ? (pageLayouts[node.id]?.frame ?? null) : null,
      places: previous ? [...previous.places, place] : [place],
      quote: previous?.quote ?? null,
      kind: previous?.kind ?? "change",
      text: previous?.text ?? "",
    });
  };
  const [words, setWords] = useState<SelectedWords | null>(null);
  const takeSelection = (event: MessageEvent, selection: PageSelection | null) => {
    if (selection === null) {
      if (words !== null && words.frame === event.source) setWords(null);
      return;
    }
    const iframe = [...(viewportElement?.querySelectorAll("[data-board-node] iframe") ?? [])].find(
      (frame): frame is HTMLIFrameElement =>
        frame instanceof HTMLIFrameElement && frame.contentWindow === event.source,
    );
    const item = iframe?.closest<HTMLElement>("[data-board-node]");
    const nodeId = item?.getAttribute("data-board-node");
    if (!iframe?.contentWindow || !item || !nodeId || !viewportElement) return;
    const frameRect = iframe.getBoundingClientRect();
    const canvasRect = viewportElement.getBoundingClientRect();
    const scale = frameRect.width / iframe.offsetWidth;
    const box = {
      left: frameRect.left + selection.rect.x * scale,
      top: frameRect.top + selection.rect.y * scale,
      right: frameRect.left + (selection.rect.x + selection.rect.w) * scale,
      bottom: frameRect.top + (selection.rect.y + selection.rect.h) * scale,
    };
    const above = box.top - canvasRect.top - SELECTION_OFFER_HEIGHT - 6;
    setWords({
      nodeId,
      frame: iframe.contentWindow,
      selection,
      area: areaOn(item.getBoundingClientRect(), box),
      left: Math.max(8, box.right - canvasRect.left - SELECTION_OFFER_WIDTH),
      top: above >= 8 ? above : box.bottom - canvasRect.top + 6,
    });
  };
  const leavePrototype = useStableCallback(() => {
    setActiveNodeId(null);
    setWords(null);
    viewportElement?.focus({ preventScroll: true });
  });
  const onPageMessage = useEffectEvent((event: MessageEvent) => {
    const message = readPageMessage(event.data);
    if (message === null) return;
    if (message.type === "exit") {
      if (activeNodeId === null) return;
      const active = viewportElement?.querySelector<HTMLIFrameElement>(
        `[data-board-node="${CSS.escape(activeNodeId)}"] iframe`,
      );
      if (!active?.contentWindow || event.source !== active.contentWindow) return;
      leavePrototype();
      return;
    }
    if (message.type === "selection") {
      takeSelection(event, message.selection);
      return;
    }
    if (message.type !== "picked" && message.type !== "area") return;
    if (commentDraft === null || event.source !== commentDraft.frame) return;
    const found = commentDraft.places.some((place) => place.requestId === message.requestId);
    if (!found) return;
    // Put the pin just outside a small target so the card never obscures its text.
    const node = nodes.find((item) => item.id === commentDraft.itemId);
    const box = message.type === "picked" ? message.element?.rect : null;
    const frame = commentDraft.pageFrame;
    const right = box ? box.x + box.w - (frame?.x ?? 0) : 0;
    const top = box ? box.y - (frame?.y ?? 0) : 0;
    const corner =
      node &&
      box &&
      box.w < node.w * 0.55 &&
      box.h < node.h * 0.4 &&
      right <= node.w &&
      top >= 0 &&
      top < node.h
        ? { kind: "spot" as const, at: { x: right / node.w, y: top / node.h } }
        : null;
    setCommentDraft({
      ...commentDraft,
      places: commentDraft.places.map((place) =>
        place.requestId !== message.requestId
          ? place
          : message.type === "picked"
            ? {
                ...place,
                mark: corner ?? place.mark,
                elements: message.element === null ? [] : [message.element],
              }
            : { ...place, elements: message.elements, pageRect: message.rect },
      ),
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes what a sandboxed page reports for a comment (its elements, its selected words); only the page can see them
  useLayoutEffect(() => {
    const listener = (event: MessageEvent) => onPageMessage(event);
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);

  const commentOnWords = () => {
    if (words === null) return;
    minimizeDraft();
    const { selection } = words;
    setActiveNodeId(null);
    setTool("comment");
    setOpenPinId(null);
    setCommentDraft({
      itemId: words.nodeId,
      others: [],
      frame: words.frame,
      pageFrame: pageLayouts[words.nodeId]?.frame ?? null,
      places: [
        {
          mark: { kind: "area", area: words.area },
          requestId: randomId(),
          elements: selection.element === null ? [] : [selection.element],
          pageRect: selection.pageRect,
        },
      ],
      quote: selection.text,
      kind: commentDraft?.kind ?? "change",
      text: "",
    });
    setWords(null);
  };

  const draftNode =
    commentDraft === null ? null : (nodes.find((node) => node.id === commentDraft.itemId) ?? null);
  const draftSpot =
    commentDraft?.places[0] === undefined ? null : markPinSpot(commentDraft.places[0].mark);
  const areaSize = (node: CanvasNode, mark: CanvasMark | undefined) =>
    mark?.kind === "area"
      ? { w: node.w * mark.area.w * camera.z, h: node.h * mark.area.h * camera.z }
      : null;
  const draftPin =
    draftSpot === null || draftNode === null
      ? null
      : {
          left: (draftNode.x + draftSpot.x * draftNode.w) * camera.z + camera.x,
          top: (draftNode.y + draftSpot.y * draftNode.h) * camera.z + camera.y,
        };
  // A comment on a later copy of a file is on the file, which now shows once.
  const { pinOwners, pinsOn, anchorsOn, openPin, openPinOwnerId } = useBoardPins({
    nodes,
    pins: props.pins,
    resolved,
    showResolved,
    previewRow: props.previewRow,
    pageLayouts,
    openPinId,
  });
  const nodeOf = (itemId: string) =>
    nodes.find((node) => node.id === (pinOwners.get(itemId) ?? itemId)) ?? null;
  /** The frames a comment on several is on, as the canvas shows them now. */
  const visualsOf = (ids: ReadonlyArray<string>): ReadonlyArray<CanvasVisual> =>
    ids.flatMap((id) => {
      const node = nodeOf(id);
      return node?.kind === "visual" ? [node.visual] : [];
    });
  const openPinNode =
    openPinOwnerId === null ? null : (nodes.find((node) => node.id === openPinOwnerId) ?? null);
  const submitComment = (how: "send" | "queue") => {
    if (commentDraft === null || draftNode?.kind !== "visual") return;
    if (commentDraft.text.trim().length === 0) return;
    const others = visualsOf(commentDraft.others);
    const annotation =
      others.length > 0
        ? canvasGroupCommentAnnotation({
            visuals: [draftNode.visual, ...others],
            at: draftSpot ?? { x: 0, y: 0 },
            kind: commentDraft.kind,
            number: nextCanvasCommentNumber(props.pins),
            comment: commentDraft.text,
            nonce: randomId(),
            now: new Date(),
          })
        : canvasCommentAnnotation({
            visual: draftNode.visual,
            pageFrame: commentDraft.pageFrame,
            targets: commentDraft.places.map((place) => ({
              mark: place.mark,
              elements: place.elements,
              pageRect: place.pageRect,
            })),
            kind: commentDraft.kind,
            number: nextCanvasCommentNumber(props.pins),
            quote: commentDraft.quote,
            comment: commentDraft.text,
            nonce: randomId(),
            now: new Date(),
          });
    if (how === "send") props.onSendComment(annotation);
    else addPreviewAnnotation(props.threadRef, annotation);
    closeComment();
  };
  const replyToComment = (pin: CanvasCommentPin, text: string, how: "send" | "queue") => {
    if (openPinNode?.kind !== "visual" || text.trim().length === 0) return;
    const annotation = canvasCommentFollowUp({
      visual: openPinNode.visual,
      others: visualsOf(pin.frames),
      pin,
      comment: text,
      nonce: randomId(),
      now: new Date(),
    });
    if (how === "send") props.onSendComment(annotation);
    else addPreviewAnnotation(props.threadRef, annotation);
    // A reply picks the conversation up again.
    if (resolved[pin.annotationId]) setCommentResolved(props.threadRef, pin.annotationId, false);
  };

  const startDrag = (
    node: CanvasNode,
    event: ReactPointerEvent<HTMLDivElement>,
    resize = false,
  ) => {
    // With Space held the press goes on to the canvas, which moves the view, over items too.
    if (event.button !== 0 || node.id === activeNodeId || spaceHeld) return;
    // Comment gestures share the viewport capture, even when they start inside a frame.
    if (tool === "comment") {
      if (node.kind !== "visual") event.stopPropagation();
      return;
    }
    event.stopPropagation();
    if (activeNodeId !== null) setActiveNodeId(null);
    if (openPinId !== null) setOpenPinId(null);
    // Keep the double click on the text while a drag still bubbles to its canvas item.
    const label =
      event.target instanceof Element ? event.target.closest("[data-canvas-text]") : null;
    (label ?? event.currentTarget).setPointerCapture(event.pointerId);
    // Shift adds it to the selection or takes it out; a press on a selected item moves them all.
    const selected = selection.includes(node.id);
    let ids: ReadonlyArray<string>;
    if (!resize && event.shiftKey) {
      ids = selected ? selection.filter((id) => id !== node.id) : [...selection, node.id];
      setSelection(ids);
      if (selected) return;
    } else {
      ids = selected ? selection : [node.id];
      if (!selected) setSelection(ids);
    }
    const group = nodes.filter((item) => ids.includes(item.id));
    setDrag({
      ids: group.map((item) => item.id),
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      view: camera,
      resize: resize ? { w: node.w, h: node.h } : null,
      from: Object.fromEntries(
        group.map((item) => [
          item.id,
          {
            ...(moved[item.id]?.viewport !== undefined
              ? { viewport: moved[item.id]!.viewport }
              : {}),
            x: item.x,
            y: item.y,
          },
        ]),
      ),
      by: { x: 0, y: 0 },
      moved: false,
      narrowTo: !event.shiftKey && selected && selection.length > 1 ? node.id : null,
    });
  };
  const dragAt = (start: Drag, event: ReactPointerEvent<HTMLDivElement>) => {
    const dx = event.clientX - start.startX;
    const dy = event.clientY - start.startY;
    if (!start.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return start;
    return { ...start, moved: true, by: { x: dx / start.view.z, y: dy / start.view.z } };
  };
  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag?.pointerId === event.pointerId) setDrag(dragAt(drag, event));
  };
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag === null || drag.pointerId !== event.pointerId) return;
    setDrag(null);
    if (event.type === "pointercancel") return;
    const final = dragAt(drag, event);
    if (final.moved) {
      moveCamera(final.view);
      moveItems(props.threadRef, draggedTo(final));
    } else if (final.narrowTo !== null) setSelection([final.narrowTo]);
  };

  const draftGroups: Record<string, ReadonlyArray<CanvasMark>> = {};
  if (commentDraft !== null) {
    draftGroups[commentDraft.itemId] = commentDraft.places.map((place) => place.mark);
  }
  const draftMarksOn = useSteadyRecord(draftGroups, sameMarks);
  /** The pin of the comment being written, at its first place once it has one. */
  const draftPinAt = useSteadyPoint(draftSpot);

  /** A comment on a whole section of a page, outlined as an area. */
  const commentOnSection = (nodeId: string, frame: Window, area: CanvasArea, pageRect: PageBox) => {
    minimizeDraft();
    const requestId = randomId();
    const view = pageLayouts[nodeId]?.frame;
    const node = nodes.find((item) => item.id === nodeId);
    const scroll = node?.kind === "visual" && node.viewport !== undefined;
    requestPageArea(
      frame,
      requestId,
      scroll && view
        ? {
            ...pageRect,
            x: pageRect.x - view.x,
            y: pageRect.y - view.y,
          }
        : pageRect,
    );
    setSelection([]);
    setActiveNodeId(null);
    setTool("comment");
    setOpenPinId(null);
    setCommentDraft({
      itemId: nodeId,
      others: [],
      frame,
      pageFrame: pageLayouts[nodeId]?.frame ?? null,
      places: [{ mark: { kind: "area", area }, requestId, elements: [], pageRect }],
      quote: null,
      kind: commentDraft?.kind ?? "change",
      text: "",
    });
  };
  /**
   * One comment on several frames as a whole, its pin near the first one's corner. The agent
   * gets each frame's file; the frames are outlined while it is written and when it is open.
   */
  const commentOnFrames = (ids: ReadonlyArray<string>, previous: CommentDraft | null = null) => {
    const frames = nodes
      .filter((node) => node.kind === "visual" && ids.includes(node.id))
      .toSorted((a, b) => a.y - b.y || a.x - b.x);
    const first = frames[0];
    if (first === undefined) return;
    if (!previous) minimizeDraft();
    else if (previous.frame) clearPagePick(previous.frame);
    setSelection([]);
    setTool("comment");
    setOpenPinId(null);
    const at = {
      x: clampShare(GROUP_PIN_INSET.x / camera.z / first.w),
      y: clampShare(GROUP_PIN_INSET.y / camera.z / first.h),
    };
    setCommentDraft({
      itemId: first.id,
      others: frames.slice(1).map((node) => node.id),
      frame: null,
      pageFrame: null,
      places: [{ mark: { kind: "spot", at }, requestId: randomId(), elements: [], pageRect: null }],
      quote: null,
      kind: previous?.kind ?? "change",
      text: previous?.text ?? "",
    });
  };
  const removeItems = useThreadViewStore((state) => state.removeItems);
  const restoreItems = useThreadViewStore((state) => state.restoreItems);
  /** Takes visuals off the canvas, and closes what was open on them. */
  const addCopy = useThreadViewStore((state) => state.addCopy);
  const canWriteFiles = useEnvironmentScope(
    props.threadRef.environmentId,
    AuthFilesystemWriteScope,
  );
  /** The page being duplicated, while its copy is written. */
  const [copyingId, setCopyingId] = useState<string | null>(null);
  /** Copies a page's file beside it; the copy shows right after it, to try changes on. */
  const duplicateVisual = async (visual: CanvasVisual) => {
    const path = duplicablePath(visual, props.workspaceRoot);
    if (path === null || props.workspaceRoot === null || copyingId !== null) return;
    setCopyingId(visual.id);
    const knownPaths = new Set<string>();
    for (const node of nodes) {
      if (node.kind !== "visual") continue;
      const nodePath = duplicablePath(node.visual, props.workspaceRoot);
      if (nodePath !== null) knownPaths.add(nodePath);
    }
    const result = await duplicatePageFile({
      m: messages,
      environmentId: props.threadRef.environmentId,
      workspaceRoot: props.workspaceRoot,
      path,
      knownPaths,
    });
    setCopyingId(null);
    if (result._tag === "copied") {
      // Beside an original its user moved; otherwise its row puts it there.
      const original = nodes.find((node) => node.id === visual.id);
      if (original?.kind === "visual" && moved[visual.id] !== undefined) {
        const to = nextVariantPlacement(original, nodes);
        moveItem(props.threadRef, copyVisualId(result.path), to);
      }
      addCopy(props.threadRef, { path: result.path, of: visual.id });
      return;
    }
    const title = visual.title;
    toastManager.add({
      type: "error",
      title: gt`Could not duplicate ${{ title }}`,
      description: result.reason,
    });
  };
  const removeVisuals = (visuals: ReadonlyArray<CanvasVisual>) => {
    const ids = new Set(visuals.map((visual) => visual.id));
    const fromPreview = visuals.filter((v) => v.kind === "page" && v.resource._tag === "preview");
    const files = visuals.filter((v) => !fromPreview.includes(v));
    if (fromPreview.length) props.onRemovePreview(new Set(fromPreview.map((v) => v.id)));
    if (files.length)
      removeItems(
        props.threadRef,
        Object.fromEntries(files.map((visual) => [visual.id, visualVersion(visual)])),
      );
    if (commentDraft !== null && ids.has(commentDraft.itemId)) minimizeDraft();
    const discarded = new Set(fromPreview.map((v) => v.id));
    if (discarded.size)
      setParked((previous) => previous.filter((item) => !discarded.has(item.itemId)));
    if (activeNodeId !== null && ids.has(activeNodeId)) setActiveNodeId(null);
    setOpenPinId(null);
  };

  // Every frame gets the same handlers, which take its id, so moving the view re-renders no frame.
  const nodeById = (id: string) => nodes.find((node) => node.id === id) ?? null;
  const visualById = (id: string) => {
    const node = nodeById(id);
    return node?.kind === "visual" ? node.visual : null;
  };
  const onNodePause = useStableCallback((id: string, paused: boolean) => {
    setPausedId(paused ? id : null);
    if (!paused && activeNodeId !== id) {
      chooseTool("move");
      setSelection([id]);
    }
  });
  const showScreen = (id: string, screen: CanvasSize | null) => {
    const node = nodeById(id);
    if (
      node?.kind !== "visual" ||
      (screen ? node.viewport?.w === screen.w && node.viewport.h === screen.h : !node.viewport)
    )
      return;
    // A long reference needs its own column, otherwise it covers manually placed designs.
    // Keep its top edge under the pointer and leave the rest of the layout untouched.
    const capture =
      node.visual.kind === "page" && node.visual.resource._tag === "preview"
        ? node.visual.resource
        : null;
    const previous = moved[id]?.beforeExpand;
    const expand =
      capture &&
      !screen &&
      nodes.some(
        (other) =>
          other.id !== id &&
          other.y + other.h > node.y &&
          other.x < node.x + capture.width &&
          other.x + other.w > node.x,
      );
    const position =
      expand && capture
        ? { x: (bounds?.x ?? node.x) - capture.width - CANVAS_LAYOUT.gap, y: node.y }
        : (previous ?? { x: node.x, y: node.y });
    moveItem(props.threadRef, id, {
      ...position,
      viewport: screen,
      ...(expand ? { beforeExpand: { x: node.x, y: node.y } } : {}),
    });
    // A new viewport can change the location of the active comment.
    if (commentDraft?.itemId === id) minimizeDraft();
    setOpenPinId(null);
    moveCamera({
      ...camera,
      x: camera.x + (node.x - position.x) * camera.z,
      y: camera.y + (node.y - position.y) * camera.z,
    });
  };
  const onNodeScreen = useStableCallback(showScreen);
  const onNodeLayout = useStableCallback(takeLayout);
  const onNodeMeasure = useStableCallback(measure);
  const onNodeCommentSection = useStableCallback(commentOnSection);
  const onNodeRemove = useStableCallback((id: string) => {
    const visual = visualById(id);
    if (visual !== null) removeVisuals([visual]);
  });
  const onNodeDuplicate = useStableCallback((id: string) => {
    const visual = visualById(id);
    if (visual !== null) void duplicateVisual(visual);
  });
  const onNodeActivate = useStableCallback((id: string) => {
    // Resume the existing browser tab, including its form state, history and scroll position.
    if (id === props.livePreviewId) {
      props.onOpenPreview();
      return;
    }
    setSelection([]);
    setOpenPinId(null);
    setPausedId(null);
    setActiveNodeId(id);
  });
  const onNodeOpenPin = useStableCallback((annotationId: string | null) => {
    minimizeDraft();
    setOpenPinId(annotationId);
    // Keeps the keys on the canvas, so Esc closes the comment.
    viewportElement?.focus({ preventScroll: true });
  });
  const onNodePointerDown = useStableCallback(
    (id: string, event: ReactPointerEvent<HTMLDivElement>) => {
      const node = nodeById(id);
      if (node !== null) startDrag(node, event);
    },
  );
  const onNodePointerMove = useStableCallback(moveDrag);
  const onNodePointerUp = useStableCallback(endDrag);

  /** A box on the canvas, where it is on screen. */
  const onScreen = (box: CanvasBounds) => ({
    left: box.x * camera.z + camera.x,
    top: box.y * camera.z + camera.y,
    width: box.w * camera.z,
    height: box.h * camera.z,
  });
  const boxAround = (boxes: ReadonlyArray<CanvasBounds>): CanvasBounds | null => {
    if (boxes.length === 0) return null;
    const left = Math.min(...boxes.map((box) => box.x));
    const top = Math.min(...boxes.map((box) => box.y));
    const right = Math.max(...boxes.map((box) => box.x + box.w));
    const bottom = Math.max(...boxes.map((box) => box.y + box.h));
    return { x: left, y: top, w: right - left, h: bottom - top };
  };
  const selectionBox = boxAround(selectedNodes);
  const resizable =
    tool === "move" &&
    !marquee &&
    selectedNodes.length === 1 &&
    selectedNodes[0]?.kind === "visual" &&
    canResizePage(selectedNodes[0].visual) &&
    activeNodeId === null
      ? selectedNodes[0]
      : null;
  /** The frames a comment on several is on: while it is written, dragged out, or open. */
  const touchedFrames = marquee?.moved && marquee.tool === "comment" ? marqueeFrames(marquee) : [];
  // Show the same clipped region during the drag that the comment will retain.
  const marqueeStyle = (box: Marquee) => {
    const region = marqueeBox(box);
    const only = touchedFrames.length === 1 ? touchedFrames[0] : null;
    if (!only) return onScreen(region);
    const x = Math.max(region.x, only.x);
    const y = Math.max(region.y, only.y);
    return onScreen({
      x,
      y,
      w: Math.min(region.x + region.w, only.x + only.w) - x,
      h: Math.min(region.y + region.h, only.y + only.h) - y,
    });
  };
  const commentedFrames =
    touchedFrames.length > 1
      ? touchedFrames
      : commentDraft !== null && commentDraft.others.length > 0
        ? [commentDraft.itemId, ...commentDraft.others].flatMap((id) => nodeOf(id) ?? [])
        : openPin !== null && openPin.frames.length > 0
          ? [openPin.itemId, ...openPin.frames].flatMap((id) => nodeOf(id) ?? [])
          : [];
  const showTitleLabels =
    (CANVAS_LAYOUT.gap + CANVAS_LAYOUT.label) * camera.z >= FRAME_NAME_SCREEN_PX;
  const showVisualLabels = CANVAS_LAYOUT.label * camera.z >= LABEL_FADE_SCREEN_PX;
  const standInActive = zoomStandIns && zooming;
  const framesBox = boxAround(selectedFrames);
  // Above the selection's labels, or under it when that is off the top.
  const groupOffer =
    tool === "move" &&
    selectedFrames.length > 1 &&
    framesBox !== null &&
    drag === null &&
    marquee === null &&
    commentDraft === null
      ? (() => {
          const box = onScreen(framesBox);
          const above = box.top - SELECTION_LABEL_HEIGHT - SELECTION_OFFER_HEIGHT - 6;
          return {
            left: Math.max(8, box.left + box.width - SELECTION_OFFER_WIDTH),
            top: above >= 8 ? above : box.top + box.height + 6,
          };
        })()
      : null;
  return (
    <>
      <div
        className={cn(
          "absolute top-3 left-1/2 z-10 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-1 overflow-x-auto [scrollbar-width:none] rounded-xl border bg-popover/95 p-1 shadow-sm backdrop-blur-md [&>*]:shrink-0",
          ABOVE_PAGES,
        )}
      >
        <OnCanvasGround>
          <CanvasToolbar
            tool={tool}
            onTool={(next) => {
              if (next === "comment" && selectedFrames.length > 1) {
                commentOnFrames(selectedFrames.map((node) => node.id));
                return;
              }
              chooseTool(next);
              // Hands the keys back to the canvas, so V, C and Esc keep working after a click.
              viewportElement?.focus({ preventScroll: true });
            }}
          />
        </OnCanvasGround>
        <OnCanvasGround>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Zoom out`}
            onClick={() => stepZoom(0.8)}
          >
            <MinusIcon />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            className="min-w-11"
            title={gt`Fit to screen`}
            onClick={() => stepZoom(null)}
          >
            {Math.round(camera.z * 100)}%
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Zoom in`}
            onClick={() => stepZoom(1.25)}
          >
            <PlusIcon />
          </Button>
        </OnCanvasGround>
        {props.livePreviewId ? (
          <OnCanvasGround>
            <Button
              variant="ghost"
              size="xs"
              aria-label={gt`Pin snapshot and return to preview`}
              title={
                props.onPin
                  ? gt`Pin snapshot and return to preview`
                  : gt`Remove a snapshot to pin another`
              }
              disabled={!props.onPin}
              onClick={props.onPin}
            >
              <PinIcon />
              <T>Pin</T>
            </Button>
          </OnCanvasGround>
        ) : null}
        {nodes.some((node) => moved[node.id] !== undefined) ? (
          <OnCanvasGround>
            <Button
              variant="outline"
              size="xs"
              className="pointer-events-auto"
              onClick={() => {
                stopAnimation();
                setSelection([]);
                resetLayout(props.threadRef);
                moveCamera(null);
              }}
            >
              <T>Reset layout</T>
            </Button>
          </OnCanvasGround>
        ) : null}
        {resolvedCount > 0 ? (
          <OnCanvasGround>
            <ResolvedCommentsButton
              count={resolvedCount}
              shown={showResolved}
              onShown={setShowResolved}
            />
          </OnCanvasGround>
        ) : null}
        {props.rows.length > (props.previewRow ? 1 : 0) ? (
          <OnCanvasGround>
            <Button
              variant="outline"
              size="icon-xs"
              className="pointer-events-auto"
              aria-label={gt`Clear canvas`}
              title={gt`Clear canvas`}
              onClick={() =>
                removeVisuals(
                  props.rows.slice(props.previewRow ? 1 : 0).flatMap((row) => row.visuals),
                )
              }
            >
              <EraserIcon />
            </Button>
          </OnCanvasGround>
        ) : null}
        {props.removedCount > 0 ? (
          <OnCanvasGround>
            <Button
              variant="outline"
              size="xs"
              className="pointer-events-auto"
              onClick={() => restoreItems(props.threadRef)}
            >
              <Undo2Icon />
              <T>
                Bring back <Var>{props.removedCount}</Var>
              </T>
            </Button>
          </OnCanvasGround>
        ) : null}
      </div>
      {freshOffScreen > 0 ? (
        <div
          className={cn(
            "pointer-events-none absolute inset-x-0 top-16 z-10 flex justify-center",
            ABOVE_PAGES,
          )}
        >
          <Button
            size="xs"
            className="pointer-events-auto"
            onClick={() =>
              moveCamera(fitCamera(canvasBounds(freshNodes), viewport, props.bottomInset))
            }
          >
            <T>
              Show <Var>{freshOffScreen}</Var> new
            </T>
          </Button>
        </div>
      ) : null}
      <div
        ref={setViewportElement}
        role="application"
        aria-label={gt`Canvas`}
        tabIndex={0}
        className={cn(
          "relative min-h-0 flex-1 touch-none overflow-hidden outline-none select-none",
          pan !== null ? "cursor-grabbing" : spaceHeld ? "cursor-grab" : "cursor-default",
        )}
        style={
          tool === "comment" && pan === null && !spaceHeld
            ? { cursor: marquee?.moved ? "crosshair" : COMMENT_CURSOR }
            : undefined
        }
        onPointerDownCapture={stopAnimation}
        onPointerDown={startPress}
        onPointerMove={movePress}
        onPointerUp={endPress}
        onPointerCancel={endPress}
        onBlur={() => setSpaceHeld(false)}
        onKeyUp={(event) => {
          if (event.key === " ") setSpaceHeld(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            if (drag !== null) setDrag(null);
            else if (marquee !== null) setMarquee(null);
            else if (commentDraft !== null) minimizeDraft();
            else if (openPinId !== null) setOpenPinId(null);
            else if (selection.length > 0) setSelection([]);
            else if (tool === "comment") setTool("move");
            else if (activeNodeId !== null) setActiveNodeId(null);
            else return;
            event.stopPropagation();
            return;
          }
          if (activeNodeId !== null) return;
          const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
          const key = event.key.toLowerCase();
          if (event.key === " ") {
            event.preventDefault();
            setSpaceHeld(true);
            return;
          }
          if ((event.metaKey || event.ctrlKey) && key === "a") {
            event.preventDefault();
            setTool("move");
            minimizeDraft();
            setSelection(nodes.map((node) => node.id));
            return;
          }
          if (plain && (event.key === "Backspace" || event.key === "Delete")) {
            if (selectedFrames.length === 0) return;
            // Off the canvas only: "Bring back" returns them, and the files keep them.
            event.preventDefault();
            removeVisuals(
              selectedFrames.flatMap((node) => (node.kind === "visual" ? [node.visual] : [])),
            );
            setSelection([]);
            return;
          }
          if (plain && key === "c" && selectedFrames.length > 1) {
            event.preventDefault();
            commentOnFrames(selectedFrames.map((node) => node.id));
            return;
          }
          if (plain && (key === "c" || key === "v")) {
            event.preventDefault();
            chooseTool(key === "c" ? "comment" : "move");
          }
        }}
      >
        <div
          className="absolute top-0 left-0 origin-top-left"
          style={
            {
              transform: `translate(${camera.x}px, ${camera.y}px) scale(${camera.z})`,
              // Frames size their labels, pins and lines from these, so a zoom re-renders none.
              "--board-zoom": camera.z,
              "--z": camera.z,
              "--board-ring-width": `${3 / camera.z}px`,
              // While the view moves, the layer is kept and only moved, not drawn again each frame.
              willChange: moving ? "transform" : undefined,
            } as CSSProperties
          }
        >
          {nodes.map((node) => (
            <CanvasNodeView
              key={node.id}
              node={node}
              threadRef={props.threadRef}
              workspaceRoot={props.workspaceRoot}
              revision={props.workspaceRevision ?? "base"}
              layer={layerOf(node.id)}
              labelled={node.kind === "title" ? showTitleLabels : showVisualLabels}
              live={live.has(node.id)}
              standIn={
                standInActive &&
                node.kind === "visual" &&
                (node.visual.kind === "page" || node.visual.kind === "render")
              }
              active={node.id === activeNodeId}
              livePreview={node.id === props.livePreviewId}
              fresh={arrival.fresh.has(node.id)}
              dragging={drag?.moved === true && drag.ids.includes(node.id)}
              commenting={tool === "comment"}
              paused={playingId !== node.id}
              onPause={onNodePause}
              onRemove={onNodeRemove}
              canDuplicate={
                node.kind === "visual" &&
                canWriteFiles &&
                duplicablePath(node.visual, props.workspaceRoot) !== null
              }
              onDuplicate={onNodeDuplicate}
              duplicating={copyingId === node.id}
              screen={node.kind === "visual" ? (node.viewport ?? null) : null}
              onScreen={onNodeScreen}
              anchors={anchorsOn[node.id] ?? NO_ANCHORS}
              onLayout={onNodeLayout}
              onCommentSection={onNodeCommentSection}
              pins={pinsOn[node.id] ?? NO_PINS}
              resolved={pinsOn[node.id] ? resolved : NO_RESOLVED}
              draftMarks={draftMarksOn[node.id] ?? NO_MARKS}
              draftPinAt={commentDraft?.itemId === node.id ? draftPinAt : null}
              openPinId={openPinOwnerId === node.id ? openPinId : null}
              onOpenPin={onNodeOpenPin}
              onActivate={onNodeActivate}
              onExit={leavePrototype}
              onMeasure={onNodeMeasure}
              onPointerDown={onNodePointerDown}
              onPointerMove={onNodePointerMove}
              onPointerUp={onNodePointerUp}
            />
          ))}
        </div>
        {/* Drawn on screen rather than on the canvas, so lines keep their width at any zoom. */}
        {selectedNodes.map((node) =>
          node.id === activeNodeId ? null : (
            <div
              key={node.id}
              data-canvas-selected
              className={cn(
                "pointer-events-none absolute rounded-sm ring-2 ring-primary",
                ABOVE_PAGES,
              )}
              style={onScreen(node)}
            />
          ),
        )}
        {resizable && (!spaceHeld || drag?.resize) ? (
          <div
            data-canvas-resize
            role="slider"
            aria-label={resizable.visual.title}
            aria-valuemin={MIN_VIEWPORT_WIDTH}
            aria-valuemax={MAX_VIEWPORT_WIDTH}
            aria-valuenow={resizable.w}
            aria-valuetext={`${resizable.w} × ${resizable.h}`}
            tabIndex={0}
            className="absolute z-20 grid size-5 -translate-1/2 cursor-nwse-resize place-items-center rounded-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            style={{
              left: (resizable.x + resizable.w) * camera.z + camera.x,
              top: (resizable.y + resizable.h) * camera.z + camera.y,
            }}
            onPointerDown={(event) => startDrag(resizable, event, true)}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onKeyDown={(event) => {
              const step = event.shiftKey ? 10 : 1;
              const x =
                event.key === "ArrowRight"
                  ? step
                  : event.key === "ArrowLeft"
                    ? -step
                    : event.key === "Home"
                      ? MIN_VIEWPORT_WIDTH - resizable.w
                      : event.key === "End"
                        ? MAX_VIEWPORT_WIDTH - resizable.w
                        : 0;
              const y = event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0;
              if (!x && !y) return;
              event.preventDefault();
              event.stopPropagation();
              stopAnimation();
              showScreen(resizable.id, resizedViewport(resizable, { x, y }));
            }}
          >
            <span className="size-2.5 rounded-xs border-2 border-primary bg-background shadow-sm" />
            {drag?.resize && drag.moved && (
              <span className="pointer-events-none absolute right-4 bottom-4 rounded-md bg-primary px-2 py-1 text-xs whitespace-nowrap text-primary-foreground tabular-nums shadow-sm">
                {resizable.w} × {resizable.h}
              </span>
            )}
          </div>
        ) : null}
        {selectedNodes.length > 1 && selectionBox !== null ? (
          <div
            className={cn("pointer-events-none absolute outline outline-primary/40", ABOVE_PAGES)}
            style={onScreen(selectionBox)}
          />
        ) : null}
        {commentedFrames.map((node) => (
          <div
            key={node.id}
            data-canvas-comment-frame
            className={cn(
              "pointer-events-none absolute rounded-xs bg-info/8 outline-2 outline-info",
              ABOVE_PAGES,
            )}
            style={onScreen(node)}
          />
        ))}
        {parked.map((draft) => {
          const node = nodeOf(draft.itemId);
          const first = draft.places[0];
          if (!node || !first) return null;
          const view = pageLayouts[node.id]?.frame;
          const projection = view && draft.pageFrame ? pageProjection(draft.pageFrame, view) : null;
          const at = markPinSpot(first.mark);
          const point = projection?.point(at) ?? at;
          if (point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) return null;
          return (
            <button
              key={draftId(draft)}
              type="button"
              aria-label={draft.text}
              data-canvas-unsent
              className="group/note absolute z-10 grid size-6 -translate-y-full place-items-center rounded-full rounded-bl-xs border border-primary bg-popover text-primary shadow-sm"
              style={{
                left: (node.x + point.x * node.w) * camera.z + camera.x,
                top: (node.y + point.y * node.h) * camera.z + camera.y,
              }}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => {
                minimizeDraft();
                setParked((previous) => previous.filter((item) => item !== draft));
                setTool("comment");
                setOpenPinId(null);
                setActiveNodeId(null);
                setCommentDraft(
                  projection && view
                    ? {
                        ...draft,
                        pageFrame: view,
                        places: draft.places.map((place) => ({
                          ...place,
                          mark: projection.place(place.mark),
                        })),
                      }
                    : draft,
                );
              }}
            >
              <MessageCircleIcon className="size-3.5" />
              <span className="pointer-events-none absolute bottom-0 left-8 hidden max-w-60 truncate rounded-md border bg-popover px-2 py-1 text-xs text-foreground shadow-sm group-hover/note:block group-focus-visible/note:block">
                {draft.text}
              </span>
            </button>
          );
        })}
        {marquee?.moved && touchedFrames.length < 2 ? (
          <div
            data-canvas-marquee
            className={cn(
              "pointer-events-none absolute rounded-xs",
              ABOVE_PAGES,
              marquee.tool === "comment"
                ? "bg-info/8 outline-2 outline-info"
                : "bg-foreground/4 outline outline-foreground/40",
            )}
            style={marqueeStyle(marquee)}
          />
        ) : null}
      </div>
      {groupOffer !== null ? (
        <SelectionCommentButton
          left={groupOffer.left}
          top={groupOffer.top}
          onComment={() => commentOnFrames(selectedFrames.map((node) => node.id))}
        />
      ) : null}
      {commentDraft !== null && draftNode?.kind === "visual" && draftPin !== null ? (
        <CommentComposer
          text={commentDraft.text}
          kind={commentDraft.kind}
          area={areaSize(draftNode, commentDraft.places[0]?.mark)}
          left={draftPin.left}
          top={draftPin.top}
          viewport={viewport}
          bottomInset={props.bottomInset}
          onChange={(text) => setCommentDraft({ ...commentDraft, text })}
          onKind={(kind) => setCommentDraft({ ...commentDraft, kind })}
          onCancel={closeComment}
          onMinimize={minimizeDraft}
          onSubmit={submitComment}
        />
      ) : null}
      {words !== null && words.nodeId === activeNodeId ? (
        <SelectionCommentButton left={words.left} top={words.top} onComment={commentOnWords} />
      ) : null}
      {openPin !== null && openPinNode?.kind === "visual" ? (
        <CommentCard
          key={openPin.annotationId}
          pin={openPin}
          area={areaSize(openPinNode, openPin.marks[0])}
          replyDrafts={props.notebook.replies}
          left={(openPinNode.x + openPin.at.x * openPinNode.w) * camera.z + camera.x}
          top={(openPinNode.y + openPin.at.y * openPinNode.h) * camera.z + camera.y}
          viewport={viewport}
          bottomInset={props.bottomInset}
          resolved={resolved[openPin.annotationId] === true}
          onClose={() => {
            setOpenPinId(null);
            viewportElement?.focus({ preventScroll: true });
          }}
          onResolve={(next) => {
            setCommentResolved(props.threadRef, openPin.annotationId, next);
            // A resolved comment leaves the canvas, unless resolved ones are shown.
            if (next && !showResolved) setOpenPinId(null);
          }}
          onRemove={(annotationId) => {
            removePreviewAnnotation(props.threadRef, annotationId);
            if (annotationId === openPin.annotationId) setOpenPinId(null);
          }}
          onReply={(text, how) => replyToComment(openPin, text, how)}
        />
      ) : null}
    </>
  );
}

// Memoized: the frames are rendered in one list, so without it a change to one remakes them all.
const CanvasNodeView = memo(function CanvasNodeView(props: {
  readonly node: CanvasNode;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | null;
  readonly revision: string;
  /** Its place in the stack: moved items over the rest, the latest moved on top. */
  readonly layer: number;
  /** Zoomed in far enough that its name shows above it; for a row's title, that it shows. */
  readonly labelled: boolean;
  readonly live: boolean;
  /** Pages show their colours in place of themselves while the canvas zooms. */
  readonly standIn: boolean;
  readonly active: boolean;
  /** Shown since the canvas was last open. */
  readonly fresh: boolean;
  readonly livePreview: boolean;
  readonly dragging: boolean;
  /** The comment tool is on: a click places a pin instead of moving the item. */
  readonly commenting: boolean;
  /** Its motion is held still. */
  readonly paused: boolean;
  readonly onPause: (id: string, paused: boolean) => void;
  /** Takes it off the canvas; the chat and its file keep it. */
  readonly onRemove: (id: string) => void;
  /** Its page can be copied beside it, to try changes on. */
  readonly canDuplicate: boolean;
  readonly onDuplicate: (id: string) => void;
  readonly duplicating: boolean;
  /** A page shown as one screen that scrolls inside, rather than whole. */
  readonly screen: CanvasSize | null;
  readonly onScreen: (id: string, screen: CanvasSize | null) => void;
  readonly onCommentSection: (
    id: string,
    frame: Window,
    area: CanvasArea,
    pageRect: PageBox,
  ) => void;
  /** The elements its comments are on, and where it reports the page is now. */
  readonly anchors: ReadonlyArray<PageAnchor>;
  readonly onLayout: (id: string, layout: CanvasPageLayout) => void;
  readonly pins: ReadonlyArray<CanvasCommentPin>;
  /** The thread's resolved comments, by their first message's id. */
  readonly resolved: Readonly<Record<string, true>>;
  /** The places of the comment being written here, and its pin once it has a place. */
  readonly draftMarks: ReadonlyArray<CanvasMark>;
  readonly draftPinAt: CanvasPoint | null;
  readonly openPinId: string | null;
  readonly onOpenPin: (annotationId: string | null) => void;
  readonly onActivate: (id: string) => void;
  readonly onExit: () => void;
  readonly onMeasure: (id: string, size: CanvasSize) => void;
  readonly onPointerDown: (id: string, event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
}) {
  const {
    node,
    threadRef,
    workspaceRoot,
    revision,
    layer,
    labelled,
    live,
    standIn,
    active,
    fresh,
    livePreview,
    dragging,
    commenting,
    paused,
    onPause,
    onRemove,
    canDuplicate,
    onDuplicate,
    duplicating,
    screen,
    onScreen,
    onCommentSection,
    anchors,
    onLayout,
    pins,
    resolved,
    draftMarks,
    draftPinAt,
    openPinId,
    onOpenPin,
    onActivate,
    onExit,
    onMeasure: onNodeMeasure,
    onPointerDown,
    onPointerMove,
    onPointerUp,
  } = props;
  const gt = useGT();
  const id = node.id;
  const hoverFrameRef = useRef<number | null>(null);
  const hoverPendingRef = useRef<{
    readonly target: HTMLDivElement;
    readonly clientX: number;
    readonly clientY: number;
  } | null>(null);
  const cancelHover = () => {
    hoverPendingRef.current = null;
    if (hoverFrameRef.current !== null) {
      cancelAnimationFrame(hoverFrameRef.current);
      hoverFrameRef.current = null;
    }
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels a pending hover animation frame when the node unmounts
  useEffect(
    () => () => {
      hoverPendingRef.current = null;
      if (hoverFrameRef.current !== null) {
        cancelAnimationFrame(hoverFrameRef.current);
        hoverFrameRef.current = null;
      }
    },
    [],
  );
  const interactive =
    node.kind === "visual" &&
    node.visual.kind !== "image" &&
    (livePreview ||
      node.visual.kind !== "page" ||
      node.visual.resource._tag !== "preview" ||
      !node.visual.resource.raster);
  const handleActivate = () => onActivate(id);
  return (
    <div
      data-board-node={id}
      data-fresh={fresh || undefined}
      className={cn(
        "group/item absolute rounded-sm",
        active ? "" : dragging ? "cursor-grabbing" : commenting ? "cursor-default" : "cursor-grab",
      )}
      style={{
        left: node.x,
        top: node.y,
        width: node.w,
        height: node.h,
        zIndex: layer === 0 ? undefined : layer,
        ...(commenting && node.kind === "visual" && !active ? { cursor: COMMENT_CURSOR } : {}),
      }}
      onPointerDown={(event) => {
        cancelHover();
        onPointerDown(id, event);
      }}
      onPointerMove={(event) => {
        onPointerMove(event);
        if (!commenting || event.buttons) return;
        hoverPendingRef.current = {
          target: event.currentTarget,
          clientX: event.clientX,
          clientY: event.clientY,
        };
        if (hoverFrameRef.current !== null) return;
        hoverFrameRef.current = requestAnimationFrame(() => {
          hoverFrameRef.current = null;
          const pending = hoverPendingRef.current;
          hoverPendingRef.current = null;
          if (!pending) return;
          const frame = pending.target.querySelector("iframe");
          if (!frame?.contentWindow) return;
          const rect = frame.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return;
          hoverPageElement(
            frame.contentWindow,
            ((pending.clientX - rect.left) * frame.offsetWidth) / rect.width,
            ((pending.clientY - rect.top) * frame.offsetHeight) / rect.height,
          );
        });
      }}
      onPointerLeave={(event) => {
        cancelHover();
        const frame = event.currentTarget.querySelector("iframe");
        if (frame?.contentWindow) hoverPageElement(frame.contentWindow, -1, -1);
      }}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={interactive && !commenting ? handleActivate : undefined}
    >
      <CanvasNodeBody
        id={id}
        kind={node.kind}
        titleText={node.kind === "title" ? node.text : null}
        note={node.kind === "note" ? node.note : null}
        visual={node.kind === "visual" ? node.visual : null}
        threadRef={threadRef}
        workspaceRoot={workspaceRoot}
        revision={revision}
        labelled={labelled}
        live={live}
        standIn={standIn}
        active={active}
        livePreview={livePreview}
        commenting={commenting}
        paused={paused}
        onPause={onPause}
        onRemove={onRemove}
        canDuplicate={canDuplicate}
        onDuplicate={onDuplicate}
        duplicating={duplicating}
        screen={screen}
        onScreen={onScreen}
        onCommentSection={onCommentSection}
        anchors={anchors}
        onLayout={onLayout}
        pins={pins}
        resolved={resolved}
        draftMarks={draftMarks}
        draftPinAt={draftPinAt}
        openPinId={openPinId}
        onOpenPin={onOpenPin}
        onActivate={onActivate}
        onExit={onExit}
        onMeasure={onNodeMeasure}
        openPreviewLabel={gt`Open preview`}
      />
    </div>
  );
});

// Memoized without node coordinates so dragging a frame or markdown note skips inner re-renders.
const CanvasNodeBody = memo(function CanvasNodeBody(props: {
  readonly id: string;
  readonly kind: CanvasNode["kind"];
  readonly titleText: string | null;
  readonly note: CanvasNode extends infer N
    ? N extends { readonly kind: "note"; readonly note: infer T }
      ? T | null
      : never
    : never;
  readonly visual: CanvasVisual | null;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | null;
  readonly revision: string;
  readonly labelled: boolean;
  readonly live: boolean;
  readonly standIn: boolean;
  readonly active: boolean;
  readonly livePreview: boolean;
  readonly commenting: boolean;
  readonly paused: boolean;
  readonly onPause: (id: string, paused: boolean) => void;
  readonly onRemove: (id: string) => void;
  readonly canDuplicate: boolean;
  readonly onDuplicate: (id: string) => void;
  readonly duplicating: boolean;
  readonly screen: CanvasSize | null;
  readonly onScreen: (id: string, screen: CanvasSize | null) => void;
  readonly onCommentSection: (
    id: string,
    frame: Window,
    area: CanvasArea,
    pageRect: PageBox,
  ) => void;
  readonly anchors: ReadonlyArray<PageAnchor>;
  readonly onLayout: (id: string, layout: CanvasPageLayout) => void;
  readonly pins: ReadonlyArray<CanvasCommentPin>;
  readonly resolved: Readonly<Record<string, true>>;
  readonly draftMarks: ReadonlyArray<CanvasMark>;
  readonly draftPinAt: CanvasPoint | null;
  readonly openPinId: string | null;
  readonly onOpenPin: (annotationId: string | null) => void;
  readonly onActivate: (id: string) => void;
  readonly onExit: () => void;
  readonly onMeasure: (id: string, size: CanvasSize) => void;
  readonly openPreviewLabel: string;
}) {
  const {
    id,
    kind,
    titleText,
    note,
    visual,
    threadRef,
    workspaceRoot,
    revision,
    labelled,
    live,
    standIn,
    active,
    livePreview,
    commenting,
    paused,
    onPause,
    onRemove,
    canDuplicate,
    onDuplicate,
    duplicating,
    screen,
    onScreen,
    onCommentSection,
    anchors,
    onLayout,
    pins,
    resolved,
    draftMarks,
    draftPinAt,
    openPinId,
    onOpenPin,
    onActivate,
    onExit,
    onMeasure: onNodeMeasure,
    openPreviewLabel,
  } = props;
  const onMeasure = (size: CanvasSize) => onNodeMeasure(id, size);
  if (kind === "title") {
    return labelled && titleText !== null ? (
      <CanvasLabel id={id} threadRef={threadRef} text={titleText} heading />
    ) : null;
  }
  if (kind === "note") {
    return note !== null ? (
      <CanvasNoteCard
        noteId={id}
        itemId={note.itemId}
        text={note.text}
        threadRef={threadRef}
        workspaceRoot={workspaceRoot}
        onMeasure={onMeasure}
      />
    ) : null;
  }
  if (visual === null) return null;
  const moving =
    (visual.kind === "page" && visual.resource._tag !== "preview") ||
    visual.kind === "video" ||
    visual.kind === "render";
  return (
    <>
      {labelled ? (
        <div
          className="absolute bottom-full left-0 flex origin-bottom-left items-end pb-1 text-xs whitespace-nowrap text-muted-foreground"
          // As wide as the frame on screen, so the pause button sits over its right edge.
          style={{ width: "calc(var(--z) * 100%)", transform: UNZOOM }}
        >
          <CanvasLabel id={id + ":label"} threadRef={threadRef} text={visual.title} />
          {livePreview && !commenting ? (
            <span className={HOVER_ACTION}>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={openPreviewLabel}
                      onPointerDown={(event) => event.stopPropagation()}
                      onDoubleClick={(event) => event.stopPropagation()}
                      onClick={() => onActivate(id)}
                    />
                  }
                >
                  <PlayIcon />
                </TooltipTrigger>
                <TooltipPopup side="top">{openPreviewLabel}</TooltipPopup>
              </Tooltip>
            </span>
          ) : null}
          {canResizePage(visual) ? (
            <PageViewButton
              original={visual.resource._tag === "preview" ? visual.resource : null}
              screen={screen}
              onScreen={(next) => onScreen(id, next)}
            />
          ) : null}
          {visual.kind === "page" && visual.resource._tag !== "preview" ? (
            <>
              {canDuplicate ? (
                <DuplicateButton busy={duplicating} onDuplicate={() => onDuplicate(id)} />
              ) : null}
              <OpenPageButton
                resource={visual.resource}
                environmentId={threadRef.environmentId}
                revision={revision}
              />
            </>
          ) : null}
          {moving ? <PauseButton paused={paused} onPause={(next) => onPause(id, next)} /> : null}
          <RemoveButton onRemove={() => onRemove(id)} />
        </div>
      ) : null}
      <div
        className={cn(
          "size-full overflow-hidden rounded-sm bg-background shadow-sm ring-1 ring-border",
          active && "ring-2 ring-primary",
        )}
      >
        <CanvasVisualView
          onExit={onExit}
          visual={visual}
          threadRef={threadRef}
          revision={revision}
          live={live}
          active={active}
          paused={paused}
          screen={screen}
          standIn={standIn}
          onCommentSection={(frame, area, pageRect) => onCommentSection(id, frame, area, pageRect)}
          anchors={anchors}
          onLayout={(layout) => onLayout(id, layout)}
          onMeasure={onMeasure}
        />
      </div>
      {pins.map((pin) => (
        <CommentPinView
          key={pin.annotationId}
          pin={pin}
          open={openPinId === pin.annotationId}
          resolved={resolved[pin.annotationId] === true}
          onToggle={() => onOpenPin(openPinId === pin.annotationId ? null : pin.annotationId)}
        />
      ))}
      {draftMarks.length > 0 ? <DraftPinView marks={draftMarks} pinAt={draftPinAt} /> : null}
    </>
  );
});

/**
 * Holds a page's or video's motion still, to comment on a moment, or lets it go. It shows on
 * hover, and stays while the item is held still.
 */
/** A frame action shown on hover: hidden, it takes no room from the frame's title. */
const HOVER_ACTION =
  "-my-1 max-w-0 shrink-0 overflow-hidden opacity-0 group-hover/item:ml-1 group-hover/item:max-w-none group-hover/item:opacity-100 has-focus-visible:ml-1 has-focus-visible:max-w-none has-focus-visible:opacity-100";
/** A frame action that stays in view, because it shows a state the frame is in. */
const SHOWN_ACTION = "-my-1 ml-1 shrink-0";

function PauseButton(props: {
  readonly paused: boolean;
  readonly onPause: (paused: boolean) => void;
}) {
  const gt = useGT();
  return (
    <span className={props.paused ? HOVER_ACTION : SHOWN_ACTION}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={props.paused ? gt`Play` : gt`Pause`}
              aria-pressed={props.paused}
              data-canvas-pause={props.paused ? "paused" : "playing"}
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                props.onPause(!props.paused);
              }}
            />
          }
        >
          {props.paused ? <PlayIcon /> : <PauseIcon />}
        </TooltipTrigger>
        <TooltipPopup side="top">
          {props.paused ? <T>Play again</T> : <T>Pause its motion, to comment on a moment</T>}
        </TooltipPopup>
      </Tooltip>
    </span>
  );
}

/** Over a frame's top right, shown on hover: takes it off the canvas. */
function RemoveButton(props: { readonly onRemove: () => void }) {
  const gt = useGT();
  return (
    <span className={HOVER_ACTION}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={gt`Remove from canvas`}
              data-canvas-remove
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                props.onRemove();
              }}
            />
          }
        >
          <XIcon />
        </TooltipTrigger>
        <TooltipPopup side="top">
          <T>Remove from canvas. The chat and the file keep it.</T>
        </TooltipPopup>
      </Tooltip>
    </span>
  );
}

const PHONE_SIZE: CanvasSize = { w: 390, h: 844 };
const TABLET_SIZE: CanvasSize = { w: 768, h: 1024 };

function PageViewButton(props: {
  readonly original: PreviewFrame | null;
  readonly screen: CanvasSize | null;
  readonly onScreen: (screen: CanvasSize | null) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const views = [
    {
      id: "whole",
      size: null,
      label: gt`Full page`,
      icon: FrameIcon,
    },
    ...(props.original
      ? [
          {
            id: "original",
            size: { w: props.original.width, h: props.original.height },
            label: gt`Original`,
            icon: FrameIcon,
          },
        ]
      : []),
    { id: "desktop", size: PAGE_SCREEN_SIZE, label: gt`Desktop`, icon: MonitorIcon },
    { id: "tablet", size: TABLET_SIZE, label: gt`Tablet`, icon: TabletIcon },
    { id: "mobile", size: PHONE_SIZE, label: gt`Mobile`, icon: SmartphoneIcon },
  ].filter(
    ({ id, size }) =>
      id === "original" ||
      !size ||
      !props.original ||
      size.w !== props.original.width ||
      size.h !== props.original.height,
  );
  const current = views.find(
    (v) => v.size?.w === props.screen?.w && v.size?.h === props.screen?.h,
  ) ?? { id: "custom", icon: FrameIcon, label: `${props.screen?.w} × ${props.screen?.h}` };
  return (
    <span
      className={cn("order-last", props.screen || open ? SHOWN_ACTION : HOVER_ACTION)}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="xs"
              aria-label={gt`Page viewport`}
              data-canvas-page-view={current.id}
            />
          }
        >
          <current.icon />
          {current.label}
          <ChevronDownIcon />
        </MenuTrigger>
        <MenuPopup align="end" className="min-w-52">
          <MenuRadioGroup
            value={current.id}
            onValueChange={(id) => {
              const view = views.find((option) => option.id === id);
              if (view) props.onScreen(view.size);
            }}
          >
            {views.map(({ id, label, icon: Icon, size }) => (
              <MenuRadioItem key={id} value={id} closeOnClick>
                <span className="flex items-center gap-2">
                  <Icon />
                  {label}
                  {size && (
                    <MenuShortcut>
                      {size.w} × {size.h}
                    </MenuShortcut>
                  )}
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    </span>
  );
}

/**
 * Lays a canvas control on the canvas's own ground, so a page behind it never shows through:
 * outline controls are see-through in dark mode, and look as they do on the empty canvas here.
 */
function OnCanvasGround(props: { readonly children: ReactNode }) {
  return (
    <span className="pointer-events-auto flex rounded-(--control-radius) bg-background">
      <span className="flex rounded-(--control-radius) bg-muted/40">{props.children}</span>
    </span>
  );
}

/** Copies a page beside itself, so a change can be tried without losing the original. */
function DuplicateButton(props: { readonly busy: boolean; readonly onDuplicate: () => void }) {
  const gt = useGT();
  return (
    <span className={HOVER_ACTION}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={gt`Duplicate`}
              disabled={props.busy}
              data-canvas-duplicate
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                props.onDuplicate();
              }}
            />
          }
        >
          <CopyPlusIcon />
        </TooltipTrigger>
        <TooltipPopup side="top">
          <T>Duplicate, to try changes on a copy</T>
        </TooltipPopup>
      </Tooltip>
    </span>
  );
}

/** Opens a page in a new tab, as a website, in the sandbox the server serves pages in. */
function OpenPageButton(props: {
  readonly resource: AssetResource;
  readonly environmentId: EnvironmentId;
  readonly revision: string;
}) {
  const gt = useGT();
  const asset = useAssetUrlState(props.environmentId, props.resource, props.revision);
  const url = asset._tag === "Success" ? asset.url : null;
  return (
    <span className={HOVER_ACTION}>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={gt`Open in a new tab`}
              disabled={url === null}
              data-canvas-open-page
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                if (url !== null) window.open(url, "_blank", "noopener,noreferrer");
              }}
            />
          }
        >
          <ExternalLinkIcon />
        </TooltipTrigger>
        <TooltipPopup side="top">
          <T>Open as a website in a new tab</T>
        </TooltipPopup>
      </Tooltip>
    </span>
  );
}

/** Keep the draft in the field. Only a committed edit belongs to the thread's local layout. */
function CanvasTextField(props: {
  readonly text: string;
  readonly label: string;
  readonly multiline?: boolean;
  readonly onFinish: (value: string | null) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const cancelled = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus the mounted editor without scrolling the canvas and select the title for renaming
  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    if (!props.multiline) input.select();
  }, [props.multiline]);
  return (
    <Textarea
      unstyled
      ref={field}
      aria-label={props.label}
      defaultValue={props.text}
      className="block cursor-text select-text"
      style={{
        display: "block",
        resize: "none",
        padding: 0,
        minHeight: "1lh",
        maxHeight: "none",
        font: "inherit",
        letterSpacing: "inherit",
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        const cancel = event.key === "Escape";
        if (
          cancel ||
          (event.key === "Enter" && (!props.multiline || event.metaKey || event.ctrlKey))
        ) {
          event.preventDefault();
          cancelled.current = cancel;
          const viewport = event.currentTarget.closest<HTMLElement>("[tabindex='0']");
          event.currentTarget.blur();
          viewport?.focus({ preventScroll: true });
        }
      }}
      onBlur={(event) => {
        const value = event.currentTarget.value;
        props.onFinish(cancelled.current || value === props.text ? null : value);
      }}
    />
  );
}

function CanvasLabel(props: {
  readonly id: string;
  readonly threadRef: ScopedThreadRef;
  readonly text: string;
  readonly heading?: boolean;
}) {
  const gt = useGT();
  const manual = useThreadViewStore(
    (s) => s.notesByThreadKey[scopedThreadKey(props.threadRef)]?.[props.id],
  );
  const edit = useThreadViewStore((s) => s.editNote);
  const [editing, setEditing] = useState(false);
  return (
    <div
      data-canvas-text=""
      dir="auto"
      className={cn(
        props.heading ? "font-medium break-words text-foreground" : "min-w-0 flex-1 pr-1",
        editing
          ? "min-w-24 rounded-xs bg-background ring-1 ring-ring"
          : props.heading
            ? "line-clamp-2 overflow-hidden"
            : "truncate",
      )}
      style={
        props.heading
          ? {
              fontSize: CANVAS_LAYOUT.titleFont,
              lineHeight: `${CANVAS_LAYOUT.titleHeight}px`,
              letterSpacing: "-0.02em",
            }
          : undefined
      }
      onDoubleClick={(event) => {
        event.stopPropagation();
        setEditing(true);
      }}
    >
      {editing ? (
        <CanvasTextField
          label={gt`Rename`}
          text={manual ?? props.text}
          onFinish={(value) => {
            if (value !== null) {
              const label = value.replace(/[\r\n]+/g, " ").trim();
              edit(props.threadRef, props.id, !label || label === props.text ? null : label);
            }
            setEditing(false);
          }}
        />
      ) : (
        (manual ?? props.text)
      )}
    </div>
  );
}

/** A row keeps personal notes across turns. An edit to an agent answer only applies to that answer. */
function CanvasNoteCard(props: {
  readonly noteId: string;
  readonly itemId: string;
  readonly text: string;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | null;
  readonly onMeasure: (size: CanvasSize) => void;
}) {
  const gt = useGT();
  const key = scopedThreadKey(props.threadRef);
  const agentId = agentNoteKey(props.noteId, props.itemId);
  const personal = useThreadViewStore((s) => s.notesByThreadKey[key]?.[props.noteId]);
  const revision = useThreadViewStore((s) => s.notesByThreadKey[key]?.[agentId]);
  const editNote = useThreadViewStore((s) => s.editNote);
  const [writing, setWriting] = useState(false);
  const compact = !props.text && !personal && !writing;
  const report = useEffectEvent((element: HTMLDivElement) =>
    props.onMeasure({ w: element.offsetWidth, h: element.offsetHeight }),
  );
  const observe = useStableCallback((element: HTMLDivElement) => {
    report(element);
    return observeResize(element, () => report(element));
  });
  const hint = gt`Saved on this device. Use a comment to ask the agent for a change.`;
  return (
    <div
      ref={observe}
      className="absolute top-0 left-0 rounded-md bg-card text-foreground shadow-sm ring-1 ring-border focus-within:ring-ring"
      style={{
        width: compact ? 240 : CANVAS_LAYOUT.noteWidth,
        padding: `${NOTE_PADDING.y}px ${NOTE_PADDING.x}px`,
      }}
    >
      <div style={{ zoom: NOTE_TEXT_ZOOM }}>
        {props.text && (
          <CanvasNoteSection
            key={agentId}
            title={revision === undefined ? gt`Agent` : gt`Agent (edited)`}
            label={gt`Edit agent note`}
            text={revision ?? props.text}
            onSave={(value) => {
              if (value !== null)
                editNote(props.threadRef, agentId, value === props.text ? null : value);
            }}
            onRestore={
              revision === undefined ? undefined : () => editNote(props.threadRef, agentId, null)
            }
          >
            <ChatMarkdown
              text={revision ?? props.text}
              cwd={props.workspaceRoot ?? undefined}
              threadRef={props.threadRef}
            />
          </CanvasNoteSection>
        )}
        <div className={cn(props.text && "mt-3 border-t border-border pt-2")}>
          {personal || writing ? (
            <CanvasNoteSection
              title={gt`My note`}
              label={gt`Edit note`}
              text={personal ?? ""}
              startEditing={writing}
              onSave={(value) => {
                if (value !== null) editNote(props.threadRef, props.noteId, value);
                setWriting(false);
              }}
            >
              <div className="text-sm whitespace-pre-wrap break-words">{personal}</div>
            </CanvasNoteSection>
          ) : (
            <button
              type="button"
              className="flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
              aria-description={hint}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => setWriting(true)}
            >
              <PlusIcon className="size-3.5" />
              <T>Add note</T>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function CanvasNoteSection(props: {
  readonly title: string;
  readonly label: string;
  readonly text: string;
  readonly startEditing?: boolean;
  readonly onSave: (value: string | null) => void;
  readonly onRestore?: (() => void) | undefined;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState(props.startEditing ?? false);
  return (
    <div
      data-canvas-text=""
      onDoubleClick={(event) => {
        if (!(event.target as Element).closest("a,button")) setEditing(true);
      }}
    >
      <div
        className="mb-1 flex items-center gap-1 text-xs font-medium text-muted-foreground"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <span className="mr-auto">{props.title}</span>
        {!editing && props.onRestore && (
          <Button
            size="icon-xs"
            variant="ghost"
            title={gt`Restore agent note`}
            aria-label={gt`Restore agent note`}
            onClick={props.onRestore}
          >
            <Undo2Icon />
          </Button>
        )}
        {!editing && (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={props.label}
            title={props.label}
            onClick={() => setEditing(true)}
          >
            <PencilIcon />
          </Button>
        )}
      </div>
      <div dir="auto">
        {editing ? (
          <>
            <CanvasTextField
              label={props.label}
              text={props.text}
              multiline
              onFinish={(value) => {
                props.onSave(value);
                setEditing(false);
              }}
            />
            <div className="mt-2 text-xs text-muted-foreground">
              <T>Only on this device. Use a comment to message the agent.</T>
            </div>
          </>
        ) : (
          props.children
        )}
      </div>
    </div>
  );
}

function CanvasVisualView(props: {
  readonly onExit: () => void;
  readonly visual: CanvasVisual;
  readonly threadRef: ScopedThreadRef;
  readonly revision: string;
  readonly live: boolean;
  readonly active: boolean;
  readonly paused: boolean;
  readonly screen: CanvasSize | null;
  readonly standIn: boolean;
  readonly onCommentSection: (frame: Window, area: CanvasArea, pageRect: PageBox) => void;
  /** The elements its comments are on, and where it reports the page is now. */
  readonly anchors: ReadonlyArray<PageAnchor>;
  readonly onLayout: (layout: CanvasPageLayout) => void;
  readonly onMeasure: (size: CanvasSize) => void;
}) {
  const { visual } = props;
  switch (visual.kind) {
    case "render":
      return props.live ? (
        <CanvasRender
          onExit={props.onExit}
          paused={props.paused}
          visual={visual}
          threadRef={props.threadRef}
          active={props.active}
          standIn={props.standIn}
          onMeasure={props.onMeasure}
        />
      ) : (
        <CanvasPlaceholder title={visual.title} />
      );
    case "page":
      if (visual.resource._tag === "preview")
        return props.live ? (
          <OfflinePage
            wholePage={!props.screen && !visual.resource.raster}
            onMeasure={props.onMeasure}
            frame={visual.resource}
            onCommentSection={props.onCommentSection}
            active={props.active}
            title={visual.title}
            anchors={props.anchors}
            onLayout={props.onLayout}
          />
        ) : (
          <CanvasPlaceholder title={visual.title} />
        );
      return props.live ? (
        <CanvasPage
          sketchKey={`${props.threadRef.environmentId}:${visual.id}:${props.screen ? "screen" : "whole"}`}
          resource={visual.resource}
          title={visual.title}
          environmentId={props.threadRef.environmentId}
          revision={props.revision}
          active={props.active}
          paused={props.paused}
          screen={props.screen}
          standIn={props.standIn}
          onCommentSection={props.onCommentSection}
          anchors={props.anchors}
          onLayout={props.onLayout}
          onMeasure={props.onMeasure}
        />
      ) : (
        <PagePlaceholder
          sketchKey={`${props.threadRef.environmentId}:${visual.id}:${props.screen ? "screen" : "whole"}`}
          title={visual.title}
          screen={props.screen}
        />
      );
    case "image":
    case "video":
      return (
        <CanvasMediaView
          media={visual.media}
          title={visual.title}
          video={visual.kind === "video"}
          drawing={isDrawing(visual)}
          environmentId={props.threadRef.environmentId}
          revision={props.revision}
          paused={props.paused}
          onMeasure={props.onMeasure}
        />
      );
  }
}

// Messages can arrive back to back before React commits. Pair each measurement
// with the last one from the same iframe, including a just-restored scroll position.
function usePageLayout(onLayout: (layout: CanvasPageLayout) => void) {
  const frame = useRef<PageBox | null>(null);
  const anchors = useRef<CanvasPageLayout["anchors"]>({});
  return (message: PageMessage, screen: boolean) => {
    if (message.type === "anchors") {
      anchors.current = Object.fromEntries(
        message.anchors.map(({ selector, at }) => [selector, at]),
      );
    } else if (screen && message.type === "viewport") {
      frame.current = message.frame;
    } else if (!screen && message.type === "box") {
      frame.current = frameOn(message.box);
    } else return;
    if (frame.current) onLayout({ frame: frame.current, anchors: anchors.current });
  };
}

function OfflinePage(props: {
  readonly wholePage: boolean;
  readonly onMeasure: (size: CanvasSize) => void;
  readonly onCommentSection: (frame: Window, area: CanvasArea, pageRect: PageBox) => void;
  readonly anchors: ReadonlyArray<PageAnchor>;
  readonly onLayout: (layout: CanvasPageLayout) => void;
  readonly frame: PreviewFrame;
  readonly active: boolean;
  readonly title: string;
}) {
  const [nonce] = useState(() => randomUUID());
  const { html, width, height } = props.frame;
  const srcDoc = offlineCanvasPage(html, width, height, nonce, props.wholePage);
  const scheme = /^<html\b[^>]*\bdata-t3-scheme="(dark|light)"/i.exec(html)?.[1];
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [sections, setSections] = useState<ReadonlyArray<PageSection>>([]);
  const [view, setView] = useState<PageBox>({ x: 0, y: 0, w: width, h: height });
  const reportLayout = usePageLayout(props.onLayout);
  const receive = useEffectEvent((event: MessageEvent) => {
    if (!event.source || event.source !== frameRef.current?.contentWindow) return;
    const message = readPageMessage(event.data);
    if (message?.type === "sections") setSections(message.sections);
    if (message?.type === "viewport") {
      setView((previous) => (samePageBox(previous, message.frame) ? previous : message.frame));
    }
    if (message?.type === "box" && props.wholePage) {
      const size = pageFrameSize(message.box);
      setView({ x: 0, y: 0, ...size });
      props.onMeasure(size);
    }
    if (message) reportLayout(message, !props.wholePage);
  });
  const requestAnchors = () => {
    const frame = frameRef.current?.contentWindow;
    if (frame && props.anchors.length) requestPageAnchors(frame, props.anchors);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- isolated documents report their scroll offset, sections and verified pin anchors
  useLayoutEffect(() => {
    const listen = (event: MessageEvent) => receive(event);
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the isolated page which comment anchors to track when its comments change
  useEffect(() => {
    const frame = frameRef.current?.contentWindow;
    if (frame && props.anchors.length) requestPageAnchors(frame, props.anchors);
  }, [props.anchors]);
  return (
    <SectionOverlay
      sections={sections}
      view={view}
      active={props.active}
      onComment={props.onCommentSection}
    >
      <iframe
        ref={frameRef}
        onLoad={requestAnchors}
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        style={{ colorScheme: scheme }}
        title={props.title}
        width={width}
        height={height}
        className={cn("block size-full border-0 bg-white", !props.active && "pointer-events-none")}
      />
    </SectionOverlay>
  );
}

function CanvasPlaceholder(props: { readonly title: string }) {
  return (
    <div className="flex size-full items-center justify-center bg-muted/60 p-8 text-center text-4xl text-muted-foreground">
      {props.title}
    </div>
  );
}

/** A page that is not running: its sketch from when it last ran, or else its name. */
function PagePlaceholder(props: {
  readonly sketchKey: string;
  readonly title: string;
  readonly screen: CanvasSize | null;
}) {
  // As it was when the page stopped: it does not change while the page is not running.
  const [sketch] = useState(() => pageSketches.get(props.sketchKey) ?? null);
  if (sketch === null) return <CanvasPlaceholder title={props.title} />;
  const view = pageView(sketch.box, props.screen);
  return (
    <div className="relative size-full overflow-hidden bg-white">
      <PageSketchView sketch={sketch} left={-view.x} top={-view.y} height={view.height} />
    </div>
  );
}

/** A page in blocks of its colours, as a map shows a coarse tile until the detail comes. */
function PageSketchView(props: {
  readonly sketch: Pick<PageSketch, "color" | "blocks">;
  readonly left: number;
  readonly top: number;
  readonly height: number;
}) {
  return (
    <svg
      aria-hidden
      data-canvas-sketch
      className="pointer-events-none absolute"
      style={{ left: props.left, top: props.top, background: props.sketch.color ?? undefined }}
      width={PAGE_VIEWPORT_WIDTH}
      height={props.height}
    >
      {props.sketch.blocks.map((block) => (
        <rect
          key={`${block.x},${block.y},${block.w},${block.h},${block.color}`}
          x={block.x}
          y={block.y}
          width={block.w}
          height={block.h}
          rx={block.r}
          fill={block.color}
          opacity={block.o}
        />
      ))}
    </svg>
  );
}

/** A page the agent rendered in the chat, from the copy T3 saved of it. */
function CanvasRender(props: {
  readonly paused: boolean;
  readonly onExit: () => void;
  readonly visual: Extract<CanvasVisual, { readonly kind: "render" }>;
  readonly threadRef: ScopedThreadRef;
  readonly active: boolean;
  readonly standIn: boolean;
  readonly onMeasure: (size: CanvasSize) => void;
}) {
  const { attachmentId, title } = props.visual.htmlRender;
  const resource: AssetResource = {
    _tag: "attachment",
    attachmentId,
    fileName: htmlRenderFileName(title),
    mimeType: "text/html",
    disposition: "inline",
  };
  // The frame keeps the first URL it loads, so later mints do not reload the page.
  const [src, setSrc] = useState<string | null>(null);
  const asset = useLongLivedAssetUrl(src === null ? props.threadRef.environmentId : null, resource);
  if (src === null && asset._tag === "Success") setSrc(asset.url);
  if (src === null) {
    return asset._tag === "Failure" ? <MissingFile name={title} /> : null;
  }
  return (
    <div
      className={cn("size-full", props.active ? "" : "pointer-events-none")}
      style={{ visibility: props.standIn ? "hidden" : undefined }}
    >
      <HtmlRenderDocument
        canvasPaused={props.paused}
        src={src}
        title={title}
        threadRef={props.threadRef}
        className="block size-full"
        containScroll
        {...(props.active ? { onUnhandledEscape: props.onExit } : {})}
        onContentHeight={(height) =>
          props.onMeasure({
            w: HTML_RENDER_COLUMN_WIDTH,
            h: htmlRenderFrameHeight(props.visual.htmlRender, HTML_RENDER_COLUMN_WIDTH, height),
          })
        }
      />
    </div>
  );
}

interface LoadedPage {
  /** The file as the agent wrote it; a new link to the same text keeps the page running. */
  readonly source: string;
  /** Where it was served from, which its links and files resolve against. */
  readonly base: string;
}

/** A page shown as one screen: the size a desktop browser shows it at. */
const PAGE_SCREEN_SIZE: CanvasSize = { w: PAGE_VIEWPORT_WIDTH, h: PAGE_VIEWPORT_HEIGHT };

/**
 * Where a page sits in its frame: shown as one screen from its top left, as a browser shows it;
 * whole, it hugs what it draws.
 */
function pageView(box: PageBox | null, screen: CanvasSize | null) {
  const x = screen ? 0 : (box?.x ?? 0);
  const y = screen ? 0 : (box?.y ?? 0);
  const height = screen
    ? screen.h
    : Math.max(PAGE_VIEWPORT_HEIGHT, y + Math.min(box?.h ?? 0, PAGE_MAX_HEIGHT));
  return { x, y, height };
}

/** The part of a page its frame shows, in the page's px, from what the page draws. */
function frameOn(box: PageBox): PageBox {
  return { x: box.x, y: box.y, ...pageFrameSize(box) };
}

/**
 * A page the agent wrote, framed to what it draws. It runs with the canvas bridge, which
 * measures it and finds the element under a comment's pin.
 */
function CanvasPage(props: {
  /** Where its sketch is remembered. */
  readonly sketchKey: string;
  readonly resource: AssetResource;
  readonly title: string;
  readonly environmentId: EnvironmentId;
  readonly revision: string;
  readonly active: boolean;
  /** Its motion is held still. */
  readonly paused: boolean;
  /** One screen that scrolls inside, rather than the whole page at once. */
  readonly screen: CanvasSize | null;
  /** The canvas zooms on a device that cannot redraw pages each step: its colours stand in. */
  readonly standIn: boolean;
  readonly onCommentSection: (frame: Window, area: CanvasArea, pageRect: PageBox) => void;
  /** The elements its comments are on, and where it reports the page is now. */
  readonly anchors: ReadonlyArray<PageAnchor>;
  readonly onLayout: (layout: CanvasPageLayout) => void;
  readonly onMeasure: (size: CanvasSize) => void;
}) {
  const asset = useAssetUrlState(props.environmentId, props.resource, props.revision);
  const url = asset._tag === "Success" ? asset.url : null;
  const [page, setPage] = useState<LoadedPage | "failed" | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the page's file to run it with the canvas bridge; the sandboxed frame cannot be reached otherwise
  useEffect(() => {
    if (url === null) return;
    const controller = new AbortController();
    void fetch(url, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.text();
      })
      .then((source) =>
        setPage((previous) =>
          previous !== null && previous !== "failed" && previous.source === source
            ? previous
            : { source, base: new URL(url, window.location.href).href },
        ),
      )
      .catch(() => {
        if (!controller.signal.aborted) setPage("failed");
      });
    return () => controller.abort();
  }, [url]);
  // From its sketch, so a page that starts again is framed and drawn as it was while it loads.
  const [remembered] = useState(() => pageSketches.get(props.sketchKey) ?? null);
  const [box, setBox] = useState<PageBox | null>(remembered?.box ?? null);
  /** The colour the page paints and the blocks it is made of, as it reports them. */
  const [color, setColor] = useState<string | null>(remembered?.color ?? null);
  const [blocks, setBlocks] = useState<ReadonlyArray<PageBlock>>(remembered?.blocks ?? []);
  /** The page has drawn itself since this frame started it. */
  const [drawn, setDrawn] = useState(false);
  const [sections, setSections] = useState<ReadonlyArray<PageSection>>([]);
  const [screenView, setScreenView] = useState<PageBox>({
    x: 0,
    y: 0,
    ...(props.screen ?? PAGE_SCREEN_SIZE),
  });
  const reportLayout = usePageLayout(props.onLayout);
  const frameRef = useRef<HTMLIFrameElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the sandboxed page which elements its comments are on, so it says where they move; only the page can find them
  useEffect(() => {
    const target = frameRef.current?.contentWindow;
    if (target && props.anchors.length > 0) requestPageAnchors(target, props.anchors);
  }, [props.anchors]);
  const onMessage = useEffectEvent((event: MessageEvent) => {
    if (event.source === null || event.source !== frameRef.current?.contentWindow) return;
    const message = readPageMessage(event.data);
    if (message?.type === "sections") setSections(message.sections);
    if (message?.type === "viewport" && props.screen) {
      setScreenView((previous) =>
        samePageBox(previous, message.frame) ? previous : message.frame,
      );
    }
    if (message) reportLayout(message, props.screen !== null);
    if (message?.type === "blocks") {
      setBlocks(message.blocks);
      if (box !== null) rememberSketch(props.sketchKey, { box, color, blocks: message.blocks });
    }
    if (message?.type !== "box") return;
    setBox(message.box);
    setColor(message.color);
    setDrawn(true);
    rememberSketch(props.sketchKey, { box: message.box, color: message.color, blocks });
    if (!props.screen) props.onMeasure(pageFrameSize(message.box));
    // A page that loaded again has forgotten which elements to follow.
    const target = frameRef.current?.contentWindow;
    if (target && props.anchors.length > 0) requestPageAnchors(target, props.anchors);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds a sandboxed page's motion still, or lets it go; only the page can reach its own animations
  useEffect(() => {
    const frame = frameRef.current?.contentWindow;
    if (frame) freezePage(frame, props.paused);
  }, [props.paused]);
  // Attach at commit: a fast page reports its size before passive effects run.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes the size a sandboxed page reports; only the page can measure itself
  useLayoutEffect(() => {
    const listener = (event: MessageEvent) => onMessage(event);
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);
  if (asset._tag === "Failure" || page === "failed") return <MissingFile name={props.title} />;
  const { x, y, height } = pageView(box, props.screen);
  if (page === null) {
    return remembered === null ? null : (
      <div className="relative size-full overflow-hidden bg-white">
        <PageSketchView sketch={remembered} left={-x} top={-y} height={height} />
      </div>
    );
  }
  const view = props.screen ? screenView : box === null ? null : frameOn(box);
  const wholePage = !props.screen;
  const srcDoc = withCanvasBridge(page.source, page.base, wholePage);
  return (
    <SectionOverlay
      sections={sections}
      view={view}
      active={props.active}
      onComment={props.onCommentSection}
    >
      {/* Same sandbox as T3's HTML file viewer: scripts run, but with an opaque origin. */}
      <iframe
        ref={frameRef}
        onLoad={(event) => {
          const frame = event.currentTarget.contentWindow;
          if (frame) freezePage(frame, props.paused);
        }}
        srcDoc={srcDoc}
        title={props.title}
        sandbox="allow-scripts allow-forms allow-popups allow-downloads"
        className={cn("absolute border-0", props.active ? "" : "pointer-events-none")}
        style={{
          left: -x,
          top: -y,
          width: props.screen?.w ?? PAGE_VIEWPORT_WIDTH,
          height,
          // Hidden, not removed: the page keeps running and shows again, as it was, at once.
          visibility: props.standIn ? "hidden" : undefined,
        }}
      />
      {props.standIn || (!drawn && remembered !== null) ? (
        <PageSketchView sketch={{ color, blocks }} left={-x} top={-y} height={height} />
      ) : null}
    </SectionOverlay>
  );
}

/** A section shortcut applies to the visible part of the section, even after scrolling. */
function SectionOverlay(props: {
  readonly children: ReactNode;
  readonly sections: ReadonlyArray<PageSection>;
  readonly view: PageBox | null;
  readonly active: boolean;
  readonly onComment: (frame: Window, area: CanvasArea, pageRect: PageBox) => void;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const { view, sections } = props;
  const show = !props.active && view !== null && sections.length >= 2;
  const hover = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!show || event.buttons) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.height <= 0) return;
    const y = view.y + ((event.clientY - rect.top) * view.h) / rect.height;
    setHovered(
      sections.findIndex((section) => y >= section.rect.y && y < section.rect.y + section.rect.h),
    );
  };
  return (
    <div
      ref={root}
      className="relative size-full overflow-hidden bg-white"
      onPointerMove={hover}
      onPointerLeave={() => setHovered(null)}
    >
      {props.children}
      {show
        ? sections.map((section, index) => {
            const rect = section.rect;
            const left = Math.max(rect.x, view.x);
            const top = Math.max(rect.y, view.y);
            const w = Math.min(rect.x + rect.w, view.x + view.w) - left;
            const h = Math.min(rect.y + rect.h, view.y + view.h) - top;
            if (w <= 0 || h <= 0) return null;
            return (
              <PageSectionEdge
                key={`${rect.y}:${section.label}`}
                number={index + 1}
                section={section}
                top={top - view.y}
                labelled={hovered === index}
                labelWidth={`calc(${view.w}px * var(--z) - 16px)`}
                onComment={() => {
                  const frame = root.current?.querySelector("iframe")?.contentWindow;
                  if (frame)
                    props.onComment(
                      frame,
                      {
                        x: (left - view.x) / view.w,
                        y: (top - view.y) / view.h,
                        w: w / view.w,
                        h: h / view.h,
                      },
                      { x: left, y: top, w, h },
                    );
                }}
              />
            );
          })
        : null}
    </div>
  );
}

/**
 * Where a section of a page starts, shown on hover: a thin line, and, for the section under the
 * pointer, its label, which starts a comment on the whole section.
 */
function PageSectionEdge(props: {
  readonly number: number;
  readonly section: PageSection;
  /** In the frame's px. */
  readonly top: number;
  readonly labelled: boolean;
  /** The most room the label has on screen, as a CSS length. */
  readonly labelWidth: string;
  readonly onComment: () => void;
}) {
  return (
    <div
      data-canvas-section={props.number}
      className="pointer-events-none absolute inset-x-0 opacity-0 group-hover/item:opacity-100 has-focus-visible:opacity-100"
      style={{ top: props.top }}
    >
      {props.number > 1 ? (
        <div
          className="absolute inset-x-0 top-0 border-t border-dashed border-muted-foreground/60"
          style={{ borderTopWidth: "calc(1px / var(--z))" }}
        />
      ) : null}
      {props.labelled ? (
        <div className="absolute top-0 right-0 origin-top-right p-2" style={{ transform: UNZOOM }}>
          <SectionCommentButton
            number={props.number}
            label={props.section.label}
            maxWidth={props.labelWidth}
            onComment={props.onComment}
          />
        </div>
      ) : null}
    </div>
  );
}

function CanvasMediaView(props: {
  readonly media: CanvasMedia;
  readonly title: string;
  readonly video: boolean;
  /** A drawing scales up cleanly, so a small one shows larger. */
  readonly drawing: boolean;
  readonly environmentId: EnvironmentId;
  readonly revision: string;
  /** A video holds still. */
  readonly paused: boolean;
  readonly onMeasure: (size: CanvasSize) => void;
}) {
  const resource = "resource" in props.media ? props.media.resource : null;
  const videoRef = useRef<HTMLVideoElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- plays or holds the video element, which has no prop for it
  useEffect(() => {
    const video = videoRef.current;
    if (video === null) return;
    if (props.paused) video.pause();
    else void video.play().catch(() => undefined);
  }, [props.paused]);
  const asset = useAssetUrlState(
    resource === null ? null : props.environmentId,
    resource,
    props.revision,
  );
  const url = "uri" in props.media ? props.media.uri : asset._tag === "Success" ? asset.url : null;
  if (url === null) {
    return asset._tag === "Failure" ? <MissingFile name={props.title} /> : null;
  }
  return props.video ? (
    <video
      ref={videoRef}
      src={url}
      muted
      loop
      autoPlay={!props.paused}
      playsInline
      className="size-full object-cover"
      onLoadedMetadata={(event) =>
        props.onMeasure(
          fitMediaSize({ w: event.currentTarget.videoWidth, h: event.currentTarget.videoHeight }),
        )
      }
    />
  ) : (
    <img
      src={url}
      alt={props.title}
      draggable={false}
      className="size-full object-contain"
      onLoad={(event) =>
        props.onMeasure(
          fitMediaSize(
            { w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight },
            props.drawing,
          ),
        )
      }
    />
  );
}

function MissingFile(props: { readonly name: string }) {
  return (
    <div className="flex size-full items-center justify-center bg-muted/60 p-8 text-center text-3xl text-muted-foreground">
      <T>
        Can't open <Var>{props.name}</Var>
      </T>
    </div>
  );
}
