// Only the workspace knows the destination, login or revision. A reader gets
// one immutable document and can return a draft, never a command to send it.
export interface ReaderDraft {
  annotations: unknown[];
  pending?: unknown;
  feedback: string;
  scrollTop: number;
}

export interface ReaderDocument {
  text: string;
  resumePending?: boolean;
  original?: string;
  baseline?: string;
  name: string;
  dark: boolean;
  language: string;
  draft: ReaderDraft;
}

export const readerReady = "portico-reader-v1";

export function isReaderDraft(value: unknown): value is ReaderDraft {
  if (!value || typeof value !== "object") return false;
  const draft = value as Partial<ReaderDraft>;
  return Array.isArray(draft.annotations) && typeof draft.feedback === "string" &&
    typeof draft.scrollTop === "number" && Number.isFinite(draft.scrollTop);
}
