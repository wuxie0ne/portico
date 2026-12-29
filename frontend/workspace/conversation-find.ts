interface Options {
  host: HTMLElement;
  viewport: HTMLElement;
  questions: string;
  answers: string;
  zh: () => boolean;
  onJump?: () => void;
  dismiss?: () => void;
}

interface Passage {
  text: string;
  nodes: Text[];
}

interface Match {
  nodes: Text[];
  start: number;
  end: number;
}

// One text run per block. Inline emphasis, links and existing annotations
// can split a word across nodes. Paragraphs, cells and answers stay distinct.
function passages(viewport: HTMLElement, selector: string) {
  const result: Passage[] = [];
  let current: Passage | undefined;
  function visit(root: Element) {
    for (let child = root.firstChild; child; child = child.nextSibling) {
      if (child instanceof Text && child.length) {
        if (!current) result.push(current = { nodes: [], text: "" });
        current.nodes.push(child);
        current.text += child.data;
      } else if (child instanceof Element) {
        if (child.matches("button, svg, textarea, select, summary, [hidden], [aria-hidden=true], [data-comment-popover]"))
          continue;
        const boundary = /^(P|LI|TH|TD|PRE|H[1-6]|BLOCKQUOTE|BR|DIV)$/.test(child.tagName);
        if (boundary) current = undefined;
        visit(child);
        if (boundary) current = undefined;
      }
    }
  }
  let previous: Element | undefined;
  for (const root of viewport.querySelectorAll(selector)) {
    if (previous?.contains(root)) continue;
    previous = root;
    current = undefined;
    visit(root);
  }
  return result;
}

function findText(runs: Passage[], query: string) {
  const pattern = new RegExp(query.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&"), "giu");
  const hits: Match[] = [];
  for (const { text, nodes } of runs) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)))
      hits.push({ nodes, start: match.index, end: match.index + match[0].length });
  }
  return hits;
}

// Build actual DOM ranges only for visible highlights, even for a one-letter
// query in a long answer. Nothing rewrites the text or calls window.find().
function rangeOf({ nodes, start, end }: Match) {
  const range = new Range();
  for (const node of nodes) {
    if (start >= 0 && start < node.length) range.setStart(node, start);
    if (end <= node.length) {
      range.setEnd(node, end);
      break;
    }
    start -= node.length;
    end -= node.length;
  }
  return range;
}

// The registry belongs to the document. Remove only this pane's ranges.
function highlights(name: string, priority: number) {
  let previous: Range[] = [];
  return (ranges: Range[] = []) => {
    if (typeof Highlight === "undefined" || !CSS.highlights) return;
    const group = CSS.highlights.get(name) ?? new Highlight();
    for (const item of previous) group.delete(item);
    for (const item of ranges) group.add(item);
    previous = ranges;
    group.priority = priority;
    if (group.size) CSS.highlights.set(name, group);
    else CSS.highlights.delete(name);
  };
}

// Keep the query and the ranges in the document that owns the text. In
// particular the sandbox never needs to expose text or a selection to Chat.
export function conversationFind({ host, viewport, questions, answers, zh, onJump, dismiss }: Options) {
  host.className = "conversationFind";
  host.hidden = true;
  host.role = "search";
  const input = document.createElement("input");
  input.role = "searchbox";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.maxLength = 256;
  input.enterKeyHint = "search";
  const output = document.createElement("output");
  const prefix = document.createElement("span");
  const count = document.createTextNode("");
  output.append(prefix, count);
  const button = (path: string) => {
    const el = document.createElement("button");
    el.type = "button";
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const shape = document.createElementNS(icon.namespaceURI, "path");
    icon.setAttribute("aria-hidden", "true");
    icon.setAttribute("viewBox", "0 0 16 16");
    shape.setAttribute("d", path);
    icon.append(shape);
    el.append(icon);
    el.onmousedown = e => { if (document.activeElement === input) e.preventDefault(); };
    return el;
  };
  const prev = button("M4 7l4-4 4 4M8 3v10");
  const next = button("M4 9l4 4 4-4M8 13V3");
  const exit = button("M4 4l8 8M12 4l-8 8");
  host.replaceChildren(input, output, prev, next, exit);

  const markAll = highlights("portico-match", 0);
  const markCurrent = highlights("portico-active-match", 1);
  let prompts: HTMLElement[] = [];
  let matches: Match[] = [];
  let runs: Passage[] | undefined;
  let index = 0;
  let query = "";
  let dirty = false;
  let typing = 0, refresh = 0;
  let composing = false;
  let selected: Range | undefined;
  let editor: HTMLTextAreaElement | undefined;
  let restore: (() => void) | undefined;
  const label = (el: HTMLElement, title: string) => {
    el.title = title;
    el.setAttribute("aria-label", title);
  };
  function controls() {
    const chinese = zh();
    input.placeholder = chinese ? "在对话中查找" : "Find in conversation";
    label(input, input.placeholder);
    label(prev, query ? (chinese ? "上一个匹配" : "Previous match") : (chinese ? "上一个问题" : "Previous question"));
    label(next, query ? (chinese ? "下一个匹配" : "Next match") : (chinese ? "下一个问题" : "Next question"));
    label(exit, chinese ? "关闭搜索" : "Close search");
    const total = query ? matches.length : prompts.length;
    prev.disabled = next.disabled = !total;
    const caption = query ? "" : chinese ? "问题 " : "Question ";
    const value = (total ? index + 1 : 0) + " / " + total;
    if (prefix.textContent !== caption) prefix.textContent = caption;
    if (count.data !== value) count.data = value;
  }

  function reveal(range: Range) {
    const prompt = range.startContainer.parentElement?.closest<HTMLDetailsElement>("details[data-prompt]");
    if (prompt && !prompt.open && viewport.contains(prompt)) prompt.open = true;
    const rect = range.getBoundingClientRect();
    const view = viewport.getBoundingClientRect();
    viewport.scrollTop += rect.top - view.top + (rect.height - view.height) / 2;
    // Code and tables may scroll horizontally inside a narrower pane.
    for (let el = range.startContainer.parentElement; el && el !== viewport; el = el.parentElement) {
      if (el.scrollWidth <= el.clientWidth || !/^(auto|scroll)$/.test(getComputedStyle(el).overflowX)) continue;
      const box = el.getBoundingClientRect();
      if (rect.left < box.left || rect.right > box.right) el.scrollLeft += rect.left - box.left - 12;
      break;
    }
  }

  // Anchor to the paragraph so expanding a long question above an
  // unfinished comment can change its absolute scroll offset safely.
  function remember() {
    const origin = viewport.scrollTop;
    const top = viewport.getBoundingClientRect().top;
    const anchor = selected ?? [...viewport.querySelectorAll(answers)]
      .find(item => item.getBoundingClientRect().bottom > top);
    const offset = (anchor?.getBoundingClientRect().top ?? top) - top;
    return () => {
      const rect = anchor?.getBoundingClientRect();
      if (rect?.height) viewport.scrollTop += rect.top - viewport.getBoundingClientRect().top - offset;
      else viewport.scrollTop = origin;
    };
  }

  function navigate(step = 0, jump = true) {
    clearTimeout(typing);
    clearTimeout(refresh);
    const changed = query !== input.value;
    if (dirty || changed) {
      query = input.value;
      dirty = false;
      if (changed) index = 0;
      prompts = query ? [] : [...viewport.querySelectorAll<HTMLElement>(questions)];
      // Reuse the text map while refining a query. Discard it on a new
      // chunk, an annotation change or closing this pane's search bar.
      matches = query ? findText(runs ??= passages(viewport, questions + ", " + answers), query) : [];
      if (!query) {
        const top = viewport.getBoundingClientRect().top;
        index = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 28 ? prompts.length - 1 :
          Math.max(0, prompts.findLastIndex(item => item.getBoundingClientRect().top <= top + 56));
      }
      markAll(matches.length <= 200 ? matches.map(rangeOf) : []);
    }
    const total = query ? matches.length : prompts.length;
    index = total ? (Math.min(index, total - 1) + (changed ? 0 : step) + total) % total : 0;
    const range = matches[index] && rangeOf(matches[index]);
    markCurrent(range ? [range] : []);
    controls();
    if (!jump || !total || (!range && !step)) return;
    onJump?.();
    if (range) reveal(range);
    else viewport.scrollTop += prompts[index].getBoundingClientRect().top - viewport.getBoundingClientRect().top - 48;
  }

  // A streamed chunk may invalidate a range. Refresh after a pause, or
  // immediately on navigation. Never move a reader because a reply changed.
  const observer = new MutationObserver(() => {
    dirty = true;
    runs = undefined;
    clearTimeout(refresh);
    if (!composing) refresh = window.setTimeout(() => navigate(0, false), 300);
  });
  function close() {
    if (host.hidden) return;
    host.hidden = true;
    composing = false;
    clearTimeout(typing);
    clearTimeout(refresh);
    observer.disconnect();
    window.removeEventListener("portico-language", controls);
    input.value = query = "";
    prompts = [];
    matches = [];
    runs = undefined;
    selected = undefined;
    editor = undefined;
    restore = undefined;
    markCurrent();
    markAll();
  }
  function finish() {
    const previous = selected, comment = editor, back = restore;
    close();
    // A floating comment can move outside the frame while jumping between
    // matches. Return to its original passage before restoring its caret.
    if (comment?.isConnected && comment.getClientRects().length) {
      back?.();
      comment.focus({ preventScroll: true });
      return;
    }
    if (dismiss) dismiss();
    else viewport.focus({ preventScroll: true });
    // Focusing a text field clears the browser selection. Restore a range
    // only while its original nodes still exist and no new selection won.
    const selection = document.getSelection();
    if (previous && !previous.collapsed && viewport.contains(previous.commonAncestorContainer) && selection?.isCollapsed) {
      back?.();
      selection.removeAllRanges();
      selection.addRange(previous);
    }
  }
  prev.onclick = () => navigate(-1);
  next.onclick = () => navigate(1);
  exit.onclick = finish;
  function changed(e: Event) {
    clearTimeout(typing);
    clearTimeout(refresh);
    composing = e instanceof InputEvent && e.isComposing;
    if (!composing && !host.hidden) typing = window.setTimeout(() => navigate(), 100);
  }
  input.oninput = changed;
  input.addEventListener("compositionend", changed);
  host.onkeydown = e => {
    if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey) return;
    const arrow = !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown");
    if (e.key !== "Escape" && e.key !== "F3" && (e.target !== input || (!arrow && e.key !== "Enter"))) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") finish();
    else navigate((arrow ? e.key === "ArrowUp" : e.shiftKey) ? -1 : 1);
  };
  return {
    open() {
      if (host.hidden) {
        const field = document.activeElement;
        if (field instanceof HTMLTextAreaElement && field.closest("[data-comment-popover], [data-annotation-id]"))
          editor = field;
        const selection = document.getSelection();
        if (selection && !selection.isCollapsed && viewport.contains(selection.getRangeAt(0).commonAncestorContainer))
          selected = selection.getRangeAt(0).cloneRange();
        if (editor || selected) restore = remember();
        host.hidden = false;
        dirty = true;
        navigate(0, false);
        observer.observe(viewport, { childList: true, characterData: true, subtree: true });
        window.addEventListener("portico-language", controls);
      }
      input.focus({ preventScroll: true });
      input.select();
    },
    close,
    dispose() {
      close();
      host.onkeydown = null;
      host.replaceChildren();
    },
  };
}
