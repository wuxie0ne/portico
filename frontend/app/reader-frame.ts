import { isReaderDraft, readerReady, type ReaderDocument, type ReaderDraft } from "../transport/reader.ts";
import { element } from "./dom.ts";
import { setMessage } from "./i18n.ts";
import { idleLock } from "./idle.ts";

interface ReaderSource {
  id?: string;
  name: string;
  load: () => Promise<Omit<ReaderDocument, "name" | "dark" | "language">>;
  waitForAnswer?: boolean;
  mounted?: () => void;
  failed?: () => void;
  update?: (draft: ReaderDraft) => void;
  scroll?: (top: number) => void;
}

// Only the workspace knows the destination. The opaque frame gets one
// snapshot and a private, revocable channel for annotations and scroll.
export function mountReader(panel: HTMLElement, signal: AbortSignal, source: ReaderSource) {
  if (signal.aborted) return;
  const note = element("div", "", panel);
  note.className = "reviewLoading";
  note.setAttribute("role", "status");
  setMessage(note, "正在打开审阅器…");

  const frame = document.createElement("iframe");
  if (source.id) frame.id = source.id;
  frame.title = source.name;
  frame.referrerPolicy = "no-referrer";
  frame.sandbox.add("allow-scripts");
  frame.style.visibility = "hidden";

  let channel: MessagePort | undefined;
  let documentData: ReaderDocument | undefined;
  let timeout = window.setTimeout(failed, 35000);
  function release() {
    clearTimeout(timeout);
    channel?.close();
    frame.remove();
  }
  signal.addEventListener("abort", () => {
    release();
    note.remove();
  }, { once: true });
  function failed() {
    if (signal.aborted) return;
    release();
    source.failed?.();
    note.hidden = false;
    setMessage(note, "审阅器加载失败，请重新打开文档");
  }

  function deliver() {
    if (documentData && channel && frame.isConnected) {
      channel.postMessage(documentData);
      documentData = undefined;
    }
  }
  window.addEventListener("message", e => {
    if (channel || !frame.isConnected || e.source !== frame.contentWindow || e.origin !== "null" ||
        e.data !== readerReady || e.ports.length !== 1) return;
    channel = e.ports[0];
    // Generation can take minutes. Only time out loading and mounting.
    if (!documentData && source.waitForAnswer) clearTimeout(timeout);
    channel.onmessage = ({ data }) => {
      if (signal.aborted || !frame.isConnected) return;
      if (data === "activity") {
        if (!document.hidden && frame.getClientRects().length && !document.querySelector(":modal")) {
          idleLock?.readerActivity();
          // Scrolling a reader need not move keyboard focus into the frame.
          window.dispatchEvent(new Event("portico-reader-activity"));
        }
      } else if (data === "mounted") {
        clearTimeout(timeout);
        note.hidden = true;
        frame.style.visibility = "visible";
        source.mounted?.();
      } else if (data === "failed") failed();
      else if (data && typeof data === "object" && !("annotations" in data) && Number.isFinite(data.scrollTop)) {
        source.scroll?.(data.scrollTop);
      } else if (isReaderDraft(data)) source.update?.(data);
    };
    deliver();
  }, { signal });

  frame.src = "/api/plannotator/reader";
  panel.append(frame);
  source.load().then(data => {
    if (signal.aborted || !frame.isConnected) return;
    if (source.waitForAnswer) {
      clearTimeout(timeout);
      timeout = window.setTimeout(failed, 35000);
    }
    documentData = {
      ...data, name: source.name,
      dark: document.documentElement.dataset.theme === "dark",
      language: document.documentElement.lang,
    };
    deliver();
  }, failed);
}
