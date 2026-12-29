// The conversation owns the source. Format only assistant text and keep the
// original text readable while the optional Markdown module is in flight.
type Renderer = typeof import("../../markdown.ts").renderAnswer;
let renderer: Renderer | undefined;
const longBlock = 8192;

// Keep stable blocks, including existing list items while a list grows.
// Only unordered lists have no start attribute to reconcile.
function patch(parent: Element, next: Element, previous: ChildNode | null, selected?: Range) {
  while (previous && next.firstChild && previous.isEqualNode(next.firstChild)) {
    previous = previous.nextSibling;
    next.firstChild.remove();
  }
  // No live nodes have changed yet. Replacing a suffix strictly after the
  // selected passage is safe, including when a later paragraph gets longer.
  if (selected && previous && selected.comparePoint(previous, 0) !== 1) return false;
  const list = next.firstElementChild;
  if (previous instanceof Element && list && list === next.firstChild &&
      list.tagName === "UL" && previous.tagName === "UL") {
    patch(previous, list, previous.firstChild);
    previous = previous.nextSibling;
    list.remove();
  }
  while (previous) {
    const stale = previous;
    previous = previous.nextSibling;
    stale.remove();
  }
  parent.append(...next.childNodes);
  return true;
}

export function agentAnswer(
  row: HTMLElement, initial: string, viewport: HTMLElement, scroll: () => void,
  load: () => Promise<{ renderAnswer: Renderer }>, trackLines = false,
) {
  const box = document.createElement("div");
  const body = document.createElement("div");
  row.append(box);
  box.append(body);
  let source = "";
  let loading = false;
  let disposed = false;
  let frame = 0;
  let formatted = "";
  let offset = 0;
  let line = 1;
  let settle = 0;
  let anchor: Element | null = null;
  let offscreen: IntersectionObserver | undefined;
  const tail = document.createElement("div");
  tail.className = "agentUnformatted";

  // A user can also be selecting the plain-text suffix itself. Extend its
  // text node in place until a Markdown pass can replace it safely.
  function showTail() {
    const suffix = source.slice(formatted.length);
    const text = tail.firstChild;
    if (text instanceof Text && suffix.startsWith(text.data)) {
      if (text.length === suffix.length) return;
      text.appendData(suffix.slice(text.length));
    } else tail.textContent = suffix;
    if (!tail.parentNode) box.append(tail);
  }

  function holdSelection() {
    // Before the first Markdown pass the whole body is already plain text.
    if (box.className && source.length > formatted.length && source.startsWith(formatted)) {
      showTail();
      scroll();
    }
    document.addEventListener("selectionchange", schedule, { once: true });
  }

  // Once the reader has moved well above a growing answer, don't parse or
  // rebuild thousands of offscreen nodes per chunk. Keep the exact received
  // suffix selectable and catch up just before it reaches the viewport.
  function resume() {
    offscreen?.disconnect();
    offscreen = undefined;
    schedule();
  }

  function paint() {
    frame = 0;
    if (disposed || !renderer) return;
    const selection = document.getSelection();
    let selected: Range | undefined;
    if (selection && !selection.isCollapsed && selection.containsNode(box, true)) {
      if (!box.className || tail.parentNode || selection.rangeCount !== 1) return holdSelection();
      selected = selection.getRangeAt(0);
    }
    if (formatted.length >= longBlock && source.startsWith(formatted) &&
        body.getBoundingClientRect().bottom > viewport.getBoundingClientRect().bottom + 480) {
      showTail();
      offscreen = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) resume();
      }, { root: viewport, rootMargin: "0px 0px 400px 0px" });
      offscreen.observe(tail);
      return;
    }
    // Inline references anywhere in the answer can be defined at its end.
    // Keep parsing relative to the last verified block across list appends.
    if (!source.startsWith(formatted) || source.includes("]:") || !anchor?.isConnected) {
      anchor = null;
      offset = 0;
      line = 1;
    }
    const next = document.createElement("div");
    const boundary = renderer(next, source.slice(offset), trackLines ? line : undefined);
    // Ordinary replies cannot open local resources or turn generated labels
    // into navigation. Keep destinations visible and selectable.
    for (const link of next.querySelectorAll("a")) {
      const url = link.dataset.project || link.getAttribute("href");
      link.replaceWith(...link.childNodes, url && url !== link.textContent ? " (" + url + ")" : "");
    }
    if (!patch(body, next, anchor || body.firstChild, selected)) return holdSelection();
    formatted = source;
    tail.remove();
    tail.textContent = "";
    if (boundary) {
      if (trackLines) for (let i = offset; i < offset + boundary; i++) if (source[i] === "\n") line++;
      offset += boundary;
      anchor = body.lastElementChild;
    } else if (anchor && !anchor.isConnected) {
      anchor = null;
      offset = 0;
      line = 1;
    }
    box.className = "agentAnswer markdown";
    scroll();
  }

  function schedule() {
    if (!disposed && !frame && !offscreen) frame = requestAnimationFrame(paint);
  }

  function update(text: string) {
    // Very large single blocks (often one code fence) have no safe split.
    // Show the incoming text immediately and batch their expensive reparse.
    clearTimeout(settle);
    if (!offscreen && formatted.length - offset >= longBlock && text.startsWith(formatted) &&
        text.length - formatted.length < 4096) {
      source = text;
      showTail();
      settle = window.setTimeout(schedule, 360);
      return;
    }
    if (offscreen) {
      if (text.startsWith(source)) {
        if (tail.firstChild instanceof Text) tail.firstChild.appendData(text.slice(source.length));
        else tail.textContent = text.slice(formatted.length);
        source = text;
        return;
      }
      resume();
    }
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
    void load()
      .then(module => {
        renderer = module.renderAnswer;
        schedule();
      }).catch(() => { loading = false; });
  }
  update(initial);
  return { update, dispose() {
    disposed = true;
    clearTimeout(settle);
    offscreen?.disconnect();
    cancelAnimationFrame(frame);
    document.removeEventListener("selectionchange", schedule);
  } };
}
