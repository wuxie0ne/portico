// Ghostty measures the grid with regular ASCII. Wait for that face before
// fitting a shared PTY. Bold and symbols load when a glyph needs them.
let terminalFont: Promise<FontFace[] | void> | undefined;
export function prepareTerminalFont() {
  return (terminalFont ??= document.fonts.load('15px "JetBrains Mono"').catch(() => {}));
}

// Compile in parallel with loading the adapter. Each pane gets independent
// mutable VT state, including when several panes open at once.
let terminalModule: Promise<WebAssembly.Module> | undefined;
export function prepareTerminalWasm() {
  return (terminalModule ??= WebAssembly.compileStreaming(
    fetch("/ghostty.wasm"),
  ).catch((error) => {
    terminalModule = undefined;
    throw error;
  }));
}
export function loadTerminalEngine() {
  return import("/ghostty-engine.js");
}

export async function mountTerminal(
  screen: HTMLElement,
  options: import("/ghostty-engine.js").TerminalOptions,
  current: () => boolean,
) {
  const [module, { createTerminal }] = await Promise.all([
    prepareTerminalWasm(),
    loadTerminalEngine(),
    prepareTerminalFont(),
  ]);
  if (!current()) return;
  const term = createTerminal(module, options);
  try {
    term.mount(screen);
    term.element.classList.add("terminalSurface");
    term.grid.classList.add("terminalGrid");
    term.textarea.classList.add("terminalInput");
    return term;
  } catch (error) {
    term.dispose();
    screen.replaceChildren();
    throw error;
  }
}
