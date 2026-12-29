import { guardRepeatedKeys } from "../frontend/keyboard/repeats.ts";
import { readerReady, type ReaderChange, type ReaderDocument, type ReaderDraft, type ReaderPosition } from "../frontend/transport/reader.ts";
export type { ReaderDraft } from "../frontend/transport/reader.ts";

interface Review extends ReaderDocument {
  failed: () => void;
  update: (draft: ReaderDraft | ReaderPosition) => void;
  subscribe?: (receive: (change: ReaderChange) => void) => () => void;
  replaced: (accepted: boolean) => void;
  layout: (left: number, right: number) => void;
}

// The frame is an opaque origin. Transfer a fresh port *from* it so the
// host never has to post a private snapshot to a wildcard target.
export function connectReader(mount: (review: Review) => void) {
  if (window.parent === window.self) return;
  guardRepeatedKeys();
  const { port1, port2 } = new MessageChannel();
  let stopped = false;
  function post(message: unknown) {
    if (!stopped) port1.postMessage(message);
  }
  // A failed render can be asynchronous or happen long after mount.
  // Never claim readiness afterwards or replace the parent's last draft.
  function failed() {
    post("failed");
    stopped = true;
    port1.onmessage = null;
  }
  port1.onmessage = ({ data }: MessageEvent<ReaderDocument>) => {
    port1.onmessage = null;
    let last = -Infinity;
    const activity = (e: Event) => {
      const now = performance.now();
      if (!e.isTrusted || now - last < 500 || (e instanceof KeyboardEvent && e.repeat)) return;
      last = now;
      post("activity");
    };
    for (const type of ["pointerdown", "keydown", "wheel", "touchmove", "beforeinput"])
      window.addEventListener(type, activity, { capture: true, passive: true });
    // Focus, unlike a wheel gesture, changes the destination in a split.
    // An iframe's native focusin does not bubble into the workspace.
    if (data.thread) window.addEventListener("focus", () => post("focus"));
    document.documentElement.lang = data.language;
    try {
      mount({
        ...data, failed, update: draft => post(draft),
        replaced: accepted => post(accepted ? "replaced" : "retained"),
        layout: (left, right) => post({ left, right }),
        subscribe: data.thread ? receive => {
          port1.onmessage = event => {
            try { receive(event.data); } catch { failed(); }
          };
          return () => { port1.onmessage = null; };
        } : undefined,
      });
      post("mounted");
    } catch {
      failed();
    }
  };
  window.parent.postMessage(readerReady, location.origin, [port2]);
}
