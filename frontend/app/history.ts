import { promptRows } from "../terminal/prompts.ts";
import { setMessage, tr } from "./i18n.ts";
import { undoNotice } from "./sessions.ts";
import { active, page, small } from "./workspace.ts";

export function canSearchPrompts() {
  return !small.matches && page === "panes" && !!active?.term?.canJumpToPrompt;
}

// One snapshot per explicit palette visit. Never retain terminal output in
// storage or treat text from the process as a command to run.
export function promptSearch() {
  const pane = active;
  const { term, generation, target } = pane;
  const valid = () => canSearchPrompts() && active === pane && pane.term === term &&
    pane.generation === generation && pane.target === target;
  const rows = promptRows(term).map(({ row, text }) => ({
    title: text,
    glyph: "terminal",
    text: [text],
    run() {
      if (!valid() || term.buffer.active.getLine(row)?.translateToString(true) !== text)
        return undoNotice(tr("终端内容已变化，请重新查找"), null, 3000);
      term.scrollLines(row - term.buffer.active.viewportY);
    },
  }));
  return () => valid() ? rows : [];
}

// Find belongs to the pane. Keep the native input and its focus across a
// reconnect, but never carry a search addon or result into another buffer.
export function terminalSearch(root) {
  const openButton = root.querySelector('[data-part="historyOpen"]');
  const locked = root.querySelector(".lockedSearch");
  const bar = root.querySelector(".terminalFind");
  const input = bar.querySelector("input");
  const status = bar.querySelector("output");
  const [prev, next, exit] = bar.querySelectorAll("button");
  let term, addon, timer, prompts;
  function result(text = "") {
    delete status.dataset.msg;
    status.value = text;
  }
  function controls() {
    prompts = !!term && !input.value && term.canJumpToPrompt;
    for (const [button, label] of [
      [prev, prompts ? "上一个提示符" : "上一个匹配"],
      [next, prompts ? "下一个提示符" : "下一个匹配"],
    ]) {
      button.disabled = !term || (!input.value && !prompts);
      button.dataset.msgTitle = label;
      button.title = tr(label);
      button.setAttribute("aria-label", button.title);
    }
    if (!term) setMessage(status, "等待重连");
    else if (prompts) setMessage(status, "跳至提示符");
    else result();
  }
  function find(backward = false, incremental = false) {
    clearTimeout(timer);
    if (!term) return;
    if (!input.value) {
      if (term.canJumpToPrompt) term.scrollPrompts(backward ? -1 : 1);
      return;
    }
    result();
    const found = backward
      ? addon.findPrevious(input.value)
      : addon.findNext(input.value, { incremental });
    if (!found) setMessage(status, "没有匹配项");
  }
  function prepare() {
    addon ??= term.createSearch((index, count) => result(index + " / " + count));
    controls();
  }
  function resume() {
    if (bar.hidden) return;
    prepare();
    if (input.value) setMessage(status, "按 Enter 重新查找");
  }
  function open(event?: Event) {
    if (!term) return;
    // Ghostty clears selection on document clicks outside its canvas.
    event?.stopPropagation();
    if (bar.hidden) {
      const selection = term.getSelectionPosition();
      if (selection && selection.start.y === selection.end.y &&
          term.buffer.active.type === "normal" && term.modes.mouseTrackingMode === "none") {
        const text = term.getSelection();
        if (text.trim() && text.length <= input.maxLength && !/[\r\n]/.test(text))
          input.value = text;
      }
      prepare();
      if (input.value) find();
    }
    bar.hidden = false;
    input.focus();
    input.select();
  }
  function close() {
    clearTimeout(timer);
    if (bar.hidden) return;
    bar.hidden = true;
    input.value = "";
    result();
    term?.clearSelection();
    addon?.clear();
  }
  function dismiss() {
    close();
    if (active?.root !== root || page !== "panes") return;
    if (term && !small.matches && !term.options.disableStdin) {
      term.focus();
      return;
    }
    // A locked terminal cannot accept focus. A narrow pane exposes Find
    // through its menu instead of the dedicated toolbar button.
    const back = [openButton, locked, root.querySelector('[data-part="paneMenu"]')]
      .find(button => button?.getClientRects().length);
    back?.focus({ preventScroll: true });
  }
  locked.onclick = openButton.onclick = open;
  function queryChanged(event: Event) {
    clearTimeout(timer);
    controls();
    if (!term || bar.hidden || ("isComposing" in event && event.isComposing)) return;
    if (!input.value) {
      addon.clear();
      term.clearSelection();
      return;
    }
    timer = setTimeout(() => find(false, true), 120);
  }
  input.addEventListener("input", queryChanged);
  input.addEventListener("compositionend", queryChanged);
  bar.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.altKey || e.metaKey)
      return;
    // Reserve arrows only in the find field. Programs keep their native
    // keyboard bindings, including in full-screen and mouse-aware TUIs.
    const arrow = !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown");
    if (
      e.key !== "Escape" &&
      e.key !== "F3" &&
      (e.target !== input || (!arrow && e.key !== "Enter"))
    )
      return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") dismiss();
    else find(arrow ? e.key === "ArrowUp" : e.shiftKey);
  };
  // Keep a click on search controls from clearing the new selection.
  bar.onclick = (event) => event.stopPropagation();
  prev.onmousedown = next.onmousedown = (e) => {
    if (document.activeElement === input) e.preventDefault();
  };
  prev.onclick = () => find(true);
  next.onclick = () => find();
  exit.onclick = dismiss;
  return {
    open,
    close,
    restoreFocus() {
      if (bar.hidden) return false;
      // A retry can remove the focused button. Never let automatic focus
      // fall through to the terminal while the search field is still open.
      if (document.activeElement === document.body)
        input.focus({ preventScroll: true });
      return true;
    },
    attach(terminal) {
      term = terminal;
      openButton.hidden = false;
      resume();
    },
    detach(keepSearch) {
      clearTimeout(timer);
      if (!keepSearch) close();
      openButton.hidden = true;
      term = addon = null;
      if (!bar.hidden) controls();
    },
    refreshPrompts() {
      if (!bar.hidden && !input.value && prompts !== term.canJumpToPrompt)
        controls();
    },
    screenChanged() {
      // A remote TUI can change screens in the middle of local typing.
      // Reset the matches without redirecting subsequent keys to the PTY.
      if (!bar.contains(document.activeElement)) return close();
      clearTimeout(timer);
      addon?.clear();
      resume();
    },
  };
}

export function terminalHistory(term, root, search) {
  const bar = root.querySelector(".terminalFind");
  const bottom = root.querySelector('[data-part="historyBottom"]');
  const viewport = root.querySelector('[data-part="viewport"]');
  let frame;
  search.attach(term);
  // A phone can show only part of the grid owned by a desktop. Keep the
  // live line visible until the user pans up or enters scrollback.
  let panned = false,
    lastTop = 0,
    panBase = 0;
  function belowViewport() {
    const grid = term.grid;
    return (
      grid.getBoundingClientRect().top +
      (grid.clientHeight * (term.buffer.active.cursorY + 1)) / term.rows -
      viewport.getBoundingClientRect().bottom
    );
  }
  function revealCursor() {
    if (frame || panned) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      const b = term.buffer.active;
      if (
        panned ||
        b.viewportY !== b.baseY ||
        !bar.hidden ||
        !viewport.clientHeight
      )
        return;
      const delta = belowViewport();
      if (delta > 0) {
        viewport.scrollTop += Math.ceil(delta) + 4;
        lastTop = viewport.scrollTop;
      }
    });
  }
  function onPan() {
    // Our own scroll event can arrive after the reply bar changes height.
    const upward = viewport.scrollTop < lastTop;
    lastTop = viewport.scrollTop;
    if ((!upward && !panned) || !small.matches || !viewport.clientHeight)
      return;
    panned = belowViewport() > 1;
    panBase = term.buffer.active.baseY;
    sync();
  }
  viewport.addEventListener("scroll", onPan);
  const cursor = term.onCursorMove(() => {
    if (small.matches && term.buffer.active.type === "normal") revealCursor();
  });
  bottom.onclick = () => {
    search.close();
    panned = false;
    term.scrollToBottom();
    sync();
    if (small.matches) revealCursor();
    if (!small.matches && !term.options.disableStdin) term.focus();
  };
  function mark(pending) {
    if (bottom.classList.contains("pending") === pending) return;
    bottom.classList.toggle("pending", pending);
    bottom.dataset.msgTitle = pending ? "收到新数据，回到最新输出" : "回到最新输出";
    bottom.title = tr(bottom.dataset.msgTitle);
    bottom.setAttribute("aria-label", bottom.title);
  }
  function sync() {
    const b = term.buffer.active;
    const hide = b.type !== "normal" || (!panned && b.viewportY === b.baseY);
    if (bottom.hidden !== hide) bottom.hidden = hide;
    if (hide) mark(false);
  }
  const scroll = term.onScroll(() => {
    // A newly opened grid may have no scrollback yet. Anchor the first
    // lines that scroll off it while the user is reading higher up.
    const b = term.buffer.active;
    if (panned && b.baseY > panBase) {
      const previous = panBase;
      panBase = b.baseY;
      if (b.viewportY === b.baseY) term.scrollToLine(previous);
    }
    sync();
  });
  function clearPan() {
    panned = false;
    sync();
  }
  small.addEventListener("change", clearPan);
  // Some engines expose only the active screen. Observe the screen actually
  // presented before clearing a search or stopping a scroll gesture.
  const touch = touchHistory(term, root);
  let screen = term.buffer.active.type;
  const change = term.onRender(() => {
    const next = term.buffer.active.type;
    if (screen === next) {
      search.refreshPrompts();
      return;
    }
    screen = next;
    touch.stop();
    search.screenChanged();
    clearPan();
  });
  const resize = term.onResize(() => {
    sync();
    if (small.matches) revealCursor();
  });
  return {
    open: search.open,
    output() {
      if (!bottom.hidden && term.buffer.active.type === "normal") mark(true);
    },
    revealCursor,
    dispose() {
      mark(false);
      cancelAnimationFrame(frame);
      viewport.removeEventListener("scroll", onPan);
      small.removeEventListener("change", clearPan);
      cursor.dispose();
      scroll.dispose();
      change.dispose();
      resize.dispose();
      touch.dispose();
      bottom.hidden = true;
      bottom.onclick = null;
    },
  };
}
function touchHistory(term, root) {
  const el = term.element;
  const viewport = root.querySelector('[data-part="viewport"]');
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const controller = new AbortController();
  let touch, frame, panning;
  function stop() {
    cancelAnimationFrame(frame);
    touch = null;
  }
  function available() {
    return (
      el.isConnected &&
      term.buffer.active.type === "normal" &&
      term.buffer.active.baseY > 0 &&
      (term.options.disableStdin || term.modes.mouseTrackingMode === "none")
    );
  }
  function move(delta) {
    // Scroll back inside the terminal first so new lines keep the text under
    // the finger still. Pan the taller grid once we reach the first line.
    const earlier = term.buffer.active.viewportY * touch.cell;
    const pan =
      delta < 0 ? Math.min(0, delta + touch.remainder + earlier) : delta;
    const top = viewport.scrollTop;
    if (pan) viewport.scrollTop += pan;
    touch.remainder += delta - (viewport.scrollTop - top);
    const lines = Math.trunc(touch.remainder / touch.cell);
    if (lines) {
      touch.remainder -= lines * touch.cell;
      term.scrollLines(lines);
    }
  }
  function coast(now) {
    if (!touch || !available()) return stop();
    const dt = Math.min(40, now - touch.time);
    touch.time = now;
    touch.speed *= Math.exp(-dt / 170);
    if (Math.abs(touch.speed) < 0.08) return stop();
    move(touch.speed * dt);
    frame = requestAnimationFrame(coast);
  }
  const options = { signal: controller.signal, passive: true };
  el.addEventListener(
    "touchstart",
    (e) => {
      stop();
      panning = e.touches.length !== 1;
      if (e.touches.length !== 1 || !available()) return;
      const cell = term.grid.clientHeight / term.rows;
      if (!cell) return;
      const t = e.touches[0];
      touch = {
        x: t.clientX,
        y: t.clientY,
        time: performance.now(),
        speed: 0,
        cell,
        remainder: 0,
      };
    },
    options,
  );
  el.addEventListener(
    "touchmove",
    (e) => {
      panning = true;
      if (!touch || e.touches.length !== 1 || !e.cancelable || !available())
        return stop();
      const t = e.touches[0],
        dy = touch.y - t.clientY;
      if (!touch.moving) {
        if (Math.abs(t.clientX - touch.x) > Math.abs(dy)) return stop();
        if (Math.abs(dy) < 4) return;
      }
      e.preventDefault();
      const now = performance.now();
      touch.moving = true;
      touch.speed = Math.max(
        -3,
        Math.min(3, dy / Math.max(8, now - touch.time)),
      );
      touch.y = t.clientY;
      touch.time = now;
      move(dy);
    },
    { ...options, passive: false },
  );
  el.addEventListener(
    "touchend",
    (e) => {
      // Ghostty focuses its hidden textarea on every canvas touchend.
      // Only a tap on a writable pane should open the software keyboard.
      if (panning || term.options.disableStdin) {
        e.stopPropagation();
        if (e.cancelable) e.preventDefault();
      }
      if (
        !touch?.moving ||
        reduced.matches ||
        performance.now() - touch.time > 80
      )
        return stop();
      frame = requestAnimationFrame(coast);
    },
    { ...options, capture: true, passive: false },
  );
  el.addEventListener("touchcancel", stop, options);
  root.addEventListener("pointerdown", stop, options);
  root.addEventListener("keydown", stop, options);
  return {
    stop,
    dispose() {
      stop();
      controller.abort();
    },
  };
}
