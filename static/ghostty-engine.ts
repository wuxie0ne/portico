import { terminalKey } from "../frontend/terminal/keyboard.ts";
import { normalizeMacOption } from "../frontend/terminal/mac-option.ts";
import { scrollMotion } from "../frontend/terminal/scroll-motion.ts";
import { cursorMotion } from "../frontend/terminal/cursor-motion.ts";
import { Ghostty, SearchAddon, Terminal, type Cell, type RenderFrame, type VT } from "./ghostty-web.js";

// Split replies from keystrokes and focus reports before ghostty-web combines
// them on onData. An ADE host elects one renderer
// to send replies on its automatic channel.
// Remove when upstream exposes a switch or separate channel for replies.
class HostVT extends Ghostty {
  declare reply?: (data: string) => void;

  routeReplies(vt: VT) {
    const take = vt.takeHostEvents.bind(vt);
    vt.takeHostEvents = () =>
      take().filter((event) => {
        if (event.type !== "reply") return true;
        this.reply?.(event.data);
        return false;
      });
    return vt;
  }

  createTerminal(...args: Parameters<Ghostty["createTerminal"]>) {
    return this.routeReplies(super.createTerminal(...args));
  }

  restoreTerminal(...args: Parameters<Ghostty["restoreTerminal"]>) {
    return this.routeReplies(super.restoreTerminal(...args));
  }
}

interface PathLink {
  text: string;
  range: { start: Cell; end: Cell };
  hover(): void;
  leave(): void;
  activate(event: MouseEvent, text: string): void;
}

export type TerminalOptions = Partial<Terminal["options"]> & {
  cols?: number;
  rows?: number;
  snapshot?: Uint8Array;
  scrollback?: number;
  smoothScroll?: boolean;
  smoothCursor?: boolean;
  cursorBlink?: boolean;
  cursorStyle?: string;
  automaticReply?: (data: string) => void;
};

export function createTerminal(module: WebAssembly.Module, { automaticReply, ...options }: TerminalOptions) {
  const ghostty = new HostVT(new WebAssembly.Instance(module));
  if (!options.snapshot) ghostty.reply = automaticReply;
  return new GhosttyTerminal({
    ...options,
    ghostty,
    autoFocus: false,
    copyOnSelect: false,
  });
}

// Browsers anchor native IME candidates to the focused textarea. Ghostty
// leaves it at (0, 0), even when a TUI positions a hidden cursor for IMEs.
// Remove when upstream passes the cursor checks in "mise run check input".
function anchorInput(term: GhosttyTerminal) {
  const area = term.textarea;
  const style = area.style;
  style.clipPath = "none";
  // The transparent textarea can retain earlier commits for IME corrections.
  // Only paint the current composition, without changing the input stream.
  const preview = document.createElement("span");
  preview.className = "ime-preedit";
  preview.setAttribute("aria-hidden", "true");
  term.grid.append(preview);
  function clearPreview() {
    preview.textContent = "";
  }
  function place() {
    const { x, y } = term.wasmTerm.getRenderView().getCursor();
    const { width, height } = term.renderer.getMetrics();
    style.position = "absolute";
    style.pointerEvents = "none";
    const column = Math.min(x, term.cols - 1);
    style.left = column * width + "px";
    style.top = Math.min(y, term.rows - 1) * height + "px";
    style.width = width + "px";
    style.height = style.lineHeight = height + "px";
    if (!preview.textContent) return;
    if (term.options.disableStdin) return clearPreview();
    const { fontSize, fontFamily, theme } = term.options;
    Object.assign(preview.style, {
      left: style.left,
      top: style.top,
      lineHeight: style.lineHeight,
      fontSize: fontSize + "px",
      fontFamily,
      backgroundColor: theme?.background,
      color: theme?.foreground,
    });
    preview.style.setProperty("--remaining", (term.cols - column) * width + "px");
  }
  function follow() {
    // The native context menu temporarily borrows the textarea at the pointer.
    if (area === document.activeElement && style.pointerEvents !== "auto") place();
  }
  // onCursorMove only reports row changes. Render also covers horizontal
  // moves, scrolling and changes to the font or cell dimensions.
  term.onRender(follow);
  area.addEventListener("focus", follow);
  area.addEventListener("compositionstart", place);
  area.addEventListener("compositionupdate", (event) => {
    if (area !== document.activeElement || term.options.disableStdin) return;
    preview.textContent = event.data;
    place();
  });
  area.addEventListener("compositionend", clearPreview);
  area.addEventListener("blur", clearPreview);
  place();
}

// Ghostty paints and schedules blinks even after focus leaves the surface.
// Mask only the paint cursor, including frames held by synchronized output.
// Keep the VT cursor intact for IMEs, snapshots and application cursor modes.
// Remove once upstream passes the focus cases in "mise run check input host".
function bindCursorFocus(term: GhosttyTerminal) {
  const vt = term.wasmTerm;
  let focused: boolean | undefined;
  function mask(view: RenderFrame) {
    const cursor = view.getCursor.bind(view);
    view.getCursor = () => {
      const state = cursor();
      return focused && !term.options.disableStdin
        ? state
        : { ...state, visible: false, blinking: false };
    };
  }
  mask(vt.getRenderView());
  const presentation = vt.getPresentation.bind(vt);
  let previous: RenderFrame = vt;
  vt.getPresentation = () => {
    const frame = presentation();
    if (frame !== vt && frame !== previous) mask(frame);
    previous = frame;
    return frame;
  };
  term.browserSurface.observeFocus(term.grid, (value) => {
    if (value === focused) return;
    focused = value;
    term.render();
  });
}

// Ghostty redraws every visible glyph for each scrollbar opacity change.
// Keep its drag handling and 1.5 s timeout. Retire when the rendering probe
// shows no repeated text paints during the upstream fade.
function skipScrollbarFade(bar: Terminal["scrollbar"]) {
  const expires = () => bar.activeAt + 1500;
  const visible = (now: number) =>
    bar.shownAt !== null && (bar.isDragging || now < expires());
  bar.getOpacity = (now) => Number(visible(now));
  bar.nextFrame = (now) => visible(now) && !bar.isDragging ? expires() : Infinity;
}

class GhosttyTerminal extends Terminal {
  declare grid: HTMLDivElement;
  declare initialTitle: string;
  declare onUserData: Terminal["onData"];
  hasPromptMarkers = false;

  // History export yields between batches. Count writes when they actually
  // reach the grid, including queued frames received before export began.
  outputRevision = 0;

  declare setMotion: (scroll: boolean, cursor: boolean) => void;

  mount(screen: HTMLElement) {
    this.grid = document.createElement("div");
    this.grid.className = "ghostty";
    screen.append(this.grid);
    this.open(this.grid);
    skipScrollbarFade(this.scrollbar);
    this.onResize(() => this.outputRevision++);
    // Each blank cell otherwise goes through text shaping on every redraw.
    // Ghostty paints backgrounds, selections, decorations and the cursor
    // separately. Scope this to the pane's text canvas. Remove when the
    // upstream renderer skips spaces or "check rendering" shows no gain.
    const ctx = this.grid.querySelector("canvas")?.getContext("2d");
    if (!ctx) throw Error("Terminal canvas unavailable");
    const fillText = ctx.fillText.bind(ctx);
    ctx.fillText = (text, x, y, maxWidth) => {
      if (text === " ") return;
      if (maxWidth === undefined) fillText(text, x, y);
      else fillText(text, x, y, maxWidth);
    };
    this.initialTitle = this.wasmTerm.getSnapshotMetadata().title;
    this.onUserData = this.onData;
    bindCursorFocus(this);
    anchorInput(this);
    const moveCursor = cursorMotion(this, this.grid);
    const moveScroll = scrollMotion(this, this.grid);
    this.setMotion = (scroll, cursor) => {
      moveScroll(scroll);
      moveCursor(cursor);
    };
    // Upstream deduplicates insertText for 100 ms after compositionend,
    // swallowing deliberate repeats. Limit that guard to the commit task.
    // Remove once the repeated-IME case in "check input" passes without it.
    this.textarea.addEventListener("compositionend", () => {
      setTimeout(() => {
        if (this.inputHandler) this.inputHandler.lastCompositionData = null;
      }, 0);
    });
  }

  handleOptionChange(name: string, value: unknown, old: unknown) {
    super.handleOptionChange(name, value, old);
    if (name === "disableStdin" && value !== old) this.render();
  }

  applyAppearance(options: TerminalOptions, root: HTMLElement) {
    const { theme, fontSize, fontFamily, scrollback } = options;
    this.setMotion(options.smoothScroll ?? true, options.smoothCursor ?? true);
    Object.assign(this.options, { theme, fontSize, fontFamily, scrollback });
    root.dataset.renderer = "canvas";
  }

  proposeDimensions() {
    // A local fit must never resize a read-only or externally owned PTY.
    const parent = this.grid.parentElement;
    if (!parent) return;
    const { width, height } = this.renderer.getMetrics();
    return {
      cols: Math.floor(parent.clientWidth / width),
      rows: Math.floor(parent.clientHeight / height),
    };
  }

  createSearch(report?: (index: number, total: number) => void) {
    const addon = new SearchAddon();
    this.loadAddon(addon);
    // Ghostty numbers matches from newest to oldest. The browser's down
    // arrow and Enter walk downward, with the oldest match numbered one.
    addon.onDidChangeResults(({ resultIndex, resultCount }) => {
      if (resultCount) report?.(resultCount - resultIndex, resultCount);
    });
    return {
      findNext: (text: string) => addon.findPrevious(text),
      findPrevious: (text: string) => addon.findNext(text),
      clear: () => addon.clear(),
    };
  }

  get canJumpToPrompt() {
    const b = this.buffer.active;
    return this.hasPromptMarkers && b.type === "normal" && b.baseY > 0;
  }

  focus() {
    this.textarea?.focus({ preventScroll: true });
  }

  get modes() {
    return {
      applicationCursorKeysMode: this.getMode(1),
      bracketedPasteMode: this.hasBracketedPaste(),
      mouseTrackingMode: this.hasMouseTracking() ? "any" : "none",
    };
  }

  paste(data: string) {
    // A CRLF paste must produce one return, including on Windows clients.
    super.paste(data.replace(/\r?\n/g, "\r"));
  }

  input(data: string) {
    super.input(data, true);
  }

  bindKeys(copy: () => void, paneActive: () => boolean) {
    const apple = /Mac|iPad|iPhone/.test(navigator.platform);
    const option = navigator.platform.startsWith("Mac") && !navigator.maxTouchPoints;
    if (option) this.element.addEventListener("keyup", normalizeMacOption, true);
    this.element.addEventListener("keydown", (event) => {
      // Ghostty's bubbling listener also encodes canceled keydowns.
      if (event.defaultPrevented) {
        event.stopImmediatePropagation();
        return;
      }
      if (this.inputHandler?.isComposing || event.isComposing ||
          event.keyCode === 229 || event.key === "Process") return;
      if (option) normalizeMacOption(event);
      const action = terminalKey(event, this, apple);
      if (action === "engine") return;
      event.stopImmediatePropagation();
      if (action === "browser") return;
      event.preventDefault();
      if (action === "copy") {
        if (!event.repeat) copy();
        return;
      }
      if (action === "cancel" || this.options.disableStdin || !paneActive()) return;
      if (action === "encode") {
        // Bypass only ghostty-web's paste shortcut. Its encoder tracks the
        // corresponding release and honors the application's keyboard flags.
        this.inputHandler?.encodeNativeKey(event, event.repeat ? 2 : 1, this.wasmTerm);
      } else {
        this.input(action.input);
      }
    }, true);
  }

  registerPathProvider(provider: {
    provideLinks(row: number, done: (links?: PathLink[]) => void): void;
  }) {
    // Ghostty uses zero-based cells and passes only the event to activate.
    const point = ({ x, y }: Cell) => ({ x: x - 1, y: y - 1 });
    this.registerLinkProvider({
      provideLinks(row, done) {
        provider.provideLinks(row + 1, (links) =>
          done(
            links?.map((link) => ({
              text: link.text,
              range: {
                start: point(link.range.start),
                end: point(link.range.end),
              },
              hover: (over) => (over ? link.hover() : link.leave()),
              activate: (event) => link.activate(event, link.text),
            })),
          ),
        );
      },
    });
  }

  // Some unsynchronized TUIs send the erase and replacement separately.
  // Coalesce a trailing full clear with the next delta before Canvas paints.
  coalesceOutput(bytes: Uint8Array) {
    return (
      bytes.at(-1) === 74 &&
      bytes.at(-2) === 50 &&
      bytes.at(-3) === 91 &&
      bytes.at(-4) === 27 &&
      !this.getMode(2026)
    );
  }

  createWriter(packet: (payload: string) => void, erase: () => void) {
    // Let libghostty identify control strings across writes and cancellations.
    // It owns prompt locations and reflow. We only need to know whether this
    // terminal has emitted OSC 133 A, so stop inspecting OSC after the first.
    const decoder = new TextDecoder();
    const clear = [27, 91, 50, 74]; // CSI 2 J
    const apc = ["apc-start", "apc-end"];
    let stops = [...apc, "osc-start", "osc-end"],
      match = 0,
      osc: string | null = null,
      pending: string | null = null;
    return (bytes: Uint8Array) => {
      this.outputRevision++;
      while (bytes.length) {
        const { consumed, reached, end } = this.writeUntil(bytes, stops);
        if (!consumed) throw Error("VT parser stalled");
        const chunk = bytes.subarray(0, consumed);
        bytes = bytes.subarray(consumed);
        if (osc !== null) {
          // Retain only the identifier and optional parameter separator.
          const n = Math.min(6 - osc.length, consumed - (end ? 1 : 0));
          if (n) osc += String.fromCharCode(...chunk.subarray(0, n));
          if (end) {
            if (
              (osc === "133;A" || osc === "133;A;") &&
              (end === "bel" || end === "st_esc" || end === "st_c1") &&
              !this.wasmTerm.isAlternateScreen()
            ) {
              this.hasPromptMarkers = true;
              stops = apc;
            }
            osc = null;
          }
        } else if (pending !== null) {
          if (pending.length + consumed > (16 << 20) + 258) pending = null;
          else pending += decoder.decode(end ? chunk.subarray(0, -1) : chunk);
          if (end) {
            if (
              pending?.startsWith("G") &&
              (end === "st_esc" || end === "st_c1")
            )
              packet(pending.slice(1));
            pending = null;
          }
        } else {
          for (let i = 0; i < chunk.length; i++) {
            if (!match) {
              i = chunk.indexOf(27, i);
              if (i < 0) break;
            }
            if (chunk[i] === clear[match]) match++;
            else match = chunk[i] === 27 ? 1 : 0;
            if (match === clear.length) {
              erase();
              match = 0;
            }
          }
        }
        if (reached.includes("apc-start")) pending = "";
        if (reached.includes("osc-start")) osc = "";
      }
    };
  }
}
