// Surface used by Portico's adapter for the vendored ghostty-web.js.
// Keep private hooks here so upgrades can be checked against the input,
// display and rendering scenarios without retyping the entire distribution.
interface Subscription {
  dispose(): void;
}

export interface RenderFrame {
  getCursor(): { x: number; y: number; visible: boolean; blinking: boolean };
}

export interface VT extends RenderFrame {
  takeHostEvents(): { type: string; data: string }[];
  getRenderView(): RenderFrame;
  getPresentation(): RenderFrame;
  getSnapshotMetadata(): { title: string };
  getKittyKeyboardFlags(): number;
  isAlternateScreen(): boolean;
}

export class Ghostty {
  constructor(instance: WebAssembly.Instance);
  createTerminal(cols: number, rows: number, options?: unknown): VT;
  restoreTerminal(snapshot: Uint8Array, options?: unknown): VT;
}

export class SearchAddon {
  onDidChangeResults(handler: (result: { resultIndex: number; resultCount: number }) => void): Subscription;
  findPrevious(text: string): boolean;
  findNext(text: string): boolean;
  clear(): void;
}

export interface Cell { x: number; y: number }
interface Link {
  text: string;
  range: { start: Cell; end: Cell };
  hover(over: boolean): void;
  activate(event: MouseEvent): void;
}

export class Terminal {
  constructor(options: { ghostty: Ghostty; autoFocus: boolean; copyOnSelect: boolean });
  cols: number;
  rows: number;
  element: HTMLElement;
  textarea: HTMLTextAreaElement;
  wasmTerm: VT;
  options: {
    disableStdin: boolean;
    fontSize: number;
    fontFamily: string;
    theme: { background: string; foreground: string; cursor?: string };
  };
  browserSurface: { observeFocus(grid: HTMLElement, onFocus: (focused: boolean) => void): void };
  inputHandler?: {
    lastCompositionData: string | null;
    isComposing: boolean;
    encodeNativeKey(event: KeyboardEvent, action: 1 | 2, term: VT): void;
  };
  renderer: {
    getMetrics(): { width: number; height: number };
    render(...args: unknown[]): unknown;
    renderCursor(x: number, y: number, style: string): void;
    theme: { cursor: string };
    cursorBlink: boolean;
    startCursorBlink(): void;
    lastCursorVisible: boolean;
    lastCursorShown: boolean;
    lastCursorPosition: Cell;
    lastCursorStyle: string;
  };
  isDisposed: boolean;
  scrollbar: {
    shownAt: number | null;
    activeAt: number;
    isDragging: boolean;
    getOpacity(now: number): number;
    nextFrame(now: number): number;
  };
  buffer: { active: {
    type: "normal" | "alternate";
    baseY: number;
    viewportY: number;
    getLine(row: number): { translateToString(trim: boolean): string } | undefined;
  } };
  open(element: HTMLElement): void;
  onResize(handler: () => void): Subscription;
  onScroll(handler: () => void): Subscription;
  hasSelection(): boolean;
  onRender(handler: (rows: { start: number; end: number }) => void): Subscription;
  onData(handler: (data: string) => void): Subscription;
  render(): void;
  remeasureFont(): void;
  dispose(): void;
  handleOptionChange(name: string, value: unknown, old: unknown): void;
  loadAddon(addon: SearchAddon): void;
  getMode(mode: number): boolean;
  hasBracketedPaste(): boolean;
  hasMouseTracking(): boolean;
  paste(data: string): void;
  input(data: string, user: boolean): void;
  registerLinkProvider(provider: {
    provideLinks(row: number, done: (links?: Link[]) => void): void;
  }): void;
  writeUntil(bytes: Uint8Array, stops: string[]): { consumed: number; reached: string[]; end?: string };
}
