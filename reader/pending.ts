import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ViewerHandle } from "@plannotator/ui/components/Viewer";
import { configurePlannotatorUI } from "@plannotator/ui/configure";
import type { Annotation } from "@plannotator/ui/types";

interface Box {
  key: string;
  annotation: Annotation | null;
  text: string;
}
interface Edit {
  id: string;
  text: string;
}
interface Pending {
  boxes: Box[];
  edit?: Edit;
}

// Unfinished words travel back to the parent only for this immutable document.
// They never enter annotations or the exported reply until explicitly added.
export function usePending(viewer: RefObject<ViewerHandle | null>, initial: unknown) {
  const saved = initial as Pending | undefined;
  const [boxes, setBoxes] = useState(saved?.boxes ?? []);
  const [edit, setEdit] = useState(saved?.edit);
  const [missing, setMissing] = useState<Box>();
  const drafts = useRef(new Map(saved?.boxes.map(box => [box.key, box]))).current;
  const list = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    configurePlannotatorUI({
      commentDraftStore: {
        get(key) {
          const box = drafts.get(key);
          return box && { text: box.text, images: [] };
        },
        set(key, { text }) {
          const previous = drafts.get(key);
          if (previous?.text === text) return;
          const annotation = viewer.current?.peekComment?.() ?? previous?.annotation ?? null;
          drafts.delete(key);
          drafts.set(key, { key, annotation, text });
          setBoxes([...drafts.values()]);
        },
        delete(key) {
          if (drafts.delete(key)) setBoxes([...drafts.values()]);
        },
        reset() {
          drafts.clear();
          setBoxes([]);
        },
      },
    });
  }, [drafts, viewer]);

  // AnnotationPanel owns its inline edit controls. Keep it mounted while
  // collapsed and notice when Save, Cancel or Escape closes the editor.
  useLayoutEffect(() => {
    const panel = list.current;
    if (!panel) return;
    let open: string | undefined;
    const observe = new MutationObserver(() => {
      const before = open;
      open = panel.querySelector<HTMLElement>("[data-annotation-id]:has(textarea)")?.dataset.annotationId;
      const closed = before !== open ? before : undefined;
      // A restored edit awaiting Resume has no textarea yet. Rendering a
      // different card must not silently discard it.
      setEdit(previous => {
        if (!previous || previous.id === closed) return;
        if (!panel.querySelector(`[data-annotation-id="${CSS.escape(previous.id)}"]`)) return;
        return previous;
      });
    });
    observe.observe(panel, { subtree: true, childList: true });
    return () => observe.disconnect();
  }, []);
  function captureEdit(field: EventTarget) {
    if (!(field instanceof HTMLTextAreaElement)) return;
    const id = field.closest<HTMLElement>("[data-annotation-id]")?.dataset.annotationId;
    if (id) setEdit({ id, text: field.value });
  }
  const resume = useCallback((box: Box | undefined) => {
    if (!box) return;
    const anchor = document.querySelector<HTMLElement>("#readerGlobal, [data-sticky-actions] button[data-print-hide]");
    const opened = box.annotation && viewer.current?.reopenComment?.(
      { ...box.annotation, text: box.text }, () => setMissing(box), anchor,
    );
    if (!opened) setMissing(box);
  }, [viewer]);
  const pending = useMemo(() => boxes.length || edit ? { boxes, edit } : undefined, [boxes, edit]);
  return {
    pending,
    list, captureEdit, resume, saved,
    missing, dismissMissing: () => {
      if (missing) drafts.delete(missing.key);
      setBoxes([...drafts.values()]);
      setMissing(undefined);
    },
  };
}
