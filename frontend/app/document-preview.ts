import { mountHTML } from "./html-preview.ts";
import { mountPDF } from "./pdf-preview.ts";

interface DocumentSource {
  host: string;
  path: string;
  size: number;
}

export function documentType(path: string) {
  if (/\.html?$/i.test(path)) return "html";
  if (/\.pdf$/i.test(path)) return "pdf";
}

// The reader owns exactly one mount. Switching back from source or opening
// a previously hidden tab starts a fresh preview of the file on disk.
export function mountDocument(parent: HTMLElement, source: DocumentSource, signal: AbortSignal) {
  const type = documentType(source.path);
  if (!type || signal.aborted) return;
  const area = document.createElement("div");
  area.className = "documentView";
  parent.append(area);
  signal.addEventListener("abort", () => area.remove(), { once: true });
  if (type === "pdf") return mountPDF(area, source, signal);
  const panes = area.closest("#panes");
  if (!panes) return mountHTML(area, source, signal);

  // Navigating to another page (or the phone sidebar) hides a resource
  // pane without unmounting it. Don't keep an interactive site running.
  let view: AbortController;
  function sync() {
    if (area.closest("[hidden]")) {
      view?.abort();
      view = undefined;
    } else if (!view && !signal.aborted) {
      view = new AbortController();
      mountHTML(area, source, AbortSignal.any([view.signal, signal]));
    }
  }
  const observer = new MutationObserver(sync);
  for (const container of [panes, document.getElementById("work")])
    observer.observe(container, { attributes: true, attributeFilter: ["hidden"] });
  signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  sync();
}
