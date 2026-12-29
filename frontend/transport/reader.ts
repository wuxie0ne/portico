// Only the workspace knows the destination, login or revision. A reader
// returns drafts, never a command to send them. Documents are immutable.
// In an ACP view only completed replies become annotation targets.
export interface ReaderTurn {
  prompt: string;
  answer: string;
  origin?: "assignment" | "summary";
}

export interface ReaderThread {
  turns: ReaderTurn[];
  truncated: boolean;
  restore?: boolean;
}

// One-based question and Markdown source line in that reply. No selected
// text or document fragments have to cross the channel to switch views.
export interface ReaderPlace {
  section: number;
  line?: number;
  top?: number;
  following?: boolean;
}

export interface ReaderChange {
  append?: ReaderTurn[];
  live?: ReaderTurn;
  preview?: boolean;
  replace?: ReaderThread;
  explicit?: boolean;
  received?: unknown[];
  resume?: boolean;
  find?: boolean;
  findKey?: string;
  place?: ReaderPlace;
}

export interface ReaderPosition {
  scrollTop: number;
  following?: boolean;
  anchor?: { block: string; top: number };
  place?: ReaderPlace;
}

export interface ReaderDraft extends ReaderPosition {
  annotations: unknown[];
  pending?: unknown;
  feedback: string;
}

export interface ReaderDocument {
  text: string;
  thread?: ReaderThread;
  resumePending?: boolean;
  original?: string;
  baseline?: string;
  name: string;
  dark: boolean;
  language: string;
  draft: ReaderDraft;
}

export const readerReady = "portico-reader-v1";

function isReaderPlace(point: ReaderPlace | null) {
  return !!point && Number.isInteger(point.section) && point.section > 0 && point.section <= 256 &&
    (point.line === undefined || (Number.isInteger(point.line) && point.line > 0 && point.line < 1_000_000)) &&
    (point.top === undefined || (Number.isFinite(point.top) && Math.abs(point.top) < 10_000_000)) &&
    (point.following === undefined || typeof point.following === "boolean");
}

export function isReaderPosition(value: unknown): value is ReaderPosition {
  if (!value || typeof value !== "object") return false;
  const { scrollTop, anchor, following, place } = value as Partial<ReaderPosition>;
  return Number.isFinite(scrollTop) && (following === undefined || typeof following === "boolean") &&
    (place === undefined || isReaderPlace(place)) &&
    (anchor === undefined || (typeof anchor?.block === "string" && /^block-\d{1,8}$/.test(anchor.block) &&
      Number.isFinite(anchor.top)));
}

export function isReaderDraft(value: unknown): value is ReaderDraft {
  if (!isReaderPosition(value)) return false;
  const draft = value as Partial<ReaderDraft>;
  return Array.isArray(draft.annotations) && typeof draft.feedback === "string";
}
