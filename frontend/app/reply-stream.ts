import { element } from "./dom.ts";

// Keep unfinished text outside the annotation frame. A later chunk may
// change paragraph boundaries, code fences and every following line number.
export function streamReply(container: HTMLElement, initial: string, signal: AbortSignal, offset?: number) {
  const box = element("div", "", container);
  if (offset === undefined) box.id = "replyStream";
  box.className = "markdown replyStream";
  box.tabIndex = 0;
  const body = element("div", initial, box);
  body.style.whiteSpace = "pre-wrap";
  if (offset) box.scrollTop = offset;
  let latest = initial;
  let render: typeof import("../../markdown.ts").render | undefined;
  function paint() {
    if (signal.aborted || !box.isConnected) return;
    const atEnd = offset === undefined && box.scrollHeight - box.scrollTop - box.clientHeight < 16;
    if (render) {
      body.style.whiteSpace = "";
      render(body, latest, "", () => {});
      for (const link of body.querySelectorAll("a")) link.removeAttribute("href");
    } else body.textContent = latest;
    if (atEnd) box.scrollTop = box.scrollHeight;
  }
  // Show the first bytes immediately, even on a cold connection.
  void import("/editor.bundle.js").then(module => module.loadMarkdown()).then(lib => {
    render = lib.render;
    paint();
  }).catch(() => { /* Plain text remains readable if the editor cannot load. */ });
  return (text: string) => {
    if (latest === text) return;
    latest = text;
    paint();
  };
}
