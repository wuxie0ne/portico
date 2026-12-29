import { guardRepeatedKeys } from "../frontend/keyboard/repeats.ts";
import { readerReady, type ReaderDocument, type ReaderDraft } from "../frontend/transport/reader.ts";
export type { ReaderDraft } from "../frontend/transport/reader.ts";

interface Review extends ReaderDocument {
  update: (draft: ReaderDraft | Pick<ReaderDraft, "scrollTop">) => void;
}

// The frame is an opaque origin. Transfer a fresh port *from* it so the
// host never has to post a private snapshot to a wildcard target.
export function connectReader(mount: (review: Review) => void) {
  if (window.parent === window.self) return;
  guardRepeatedKeys();
  const { port1, port2 } = new MessageChannel();
  const post = (message: unknown) => port1.postMessage(message);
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
    document.documentElement.lang = data.language;
    try {
      mount({ ...data, update: draft => post(draft) });
      post("mounted");
    } catch {
      post("failed");
    }
  };
  window.parent.postMessage(readerReady, location.origin, [port2]);
}
