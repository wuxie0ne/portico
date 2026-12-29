// The conversation owns the source. Format only assistant text and keep the
// original text readable while the optional Markdown module is in flight.
type Renderer = typeof import("../../markdown.ts").render;
let renderer: Renderer | undefined;

export function agentAnswer(row: HTMLElement, initial: string, scroll: () => void) {
  const box = document.createElement("div");
  const body = document.createElement("div");
  row.append(box);
  box.append(body);
  let source = "";
  let loading = false;
  let disposed = false;
  let frame = 0;

  function paint() {
    frame = 0;
    if (disposed || !renderer) return;
    const selection = document.getSelection();
    if (selection && !selection.isCollapsed && selection.containsNode(box, true)) {
      document.addEventListener("selectionchange", schedule, { once: true });
      return;
    }
    const next = document.createElement("div");
    renderer(next, source, "", () => {});
    // Ordinary replies cannot open local resources or turn generated labels
    // into navigation. Keep destinations visible and selectable.
    for (const link of next.querySelectorAll("a")) {
      const url = link.dataset.project || link.getAttribute("href");
      link.replaceWith(...link.childNodes, url && url !== link.textContent ? " (" + url + ")" : "");
    }
    // Keep completed blocks in place as the last paragraph or fence grows.
    let previous = body.firstChild;
    while (previous && next.firstChild && previous.isEqualNode(next.firstChild)) {
      previous = previous.nextSibling;
      next.firstChild.remove();
    }
    while (previous) {
      const stale = previous;
      previous = previous.nextSibling;
      stale.remove();
    }
    body.append(...next.childNodes);
    box.className = "agentAnswer markdown";
    scroll();
  }

  function schedule() {
    if (!disposed && !frame) frame = requestAnimationFrame(paint);
  }

  function update(text: string) {
    if (!box.className) {
      if (body.firstChild instanceof Text && text.startsWith(source))
        body.firstChild.appendData(text.slice(source.length));
      else body.textContent = text;
    }
    source = text;
    if (!box.className && !/[\n*`_~\[\\]/.test(text) && !/^\s*(?:#|>|-|\+|\d+[.)])/.test(text)) return;
    if (renderer) return schedule();
    if (loading) return;
    loading = true;
    void import("/editor.bundle.js")
      .then(module => module.loadMarkdown())
      .then(module => {
        renderer = module.render;
        schedule();
      }).catch(() => { loading = false; });
  }
  update(initial);
  return { update, dispose() {
    disposed = true;
    cancelAnimationFrame(frame);
    document.removeEventListener("selectionchange", schedule);
  } };
}
