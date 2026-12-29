let graphemes: Intl.Segmenter;

// Keep a short distinguishing suffix, often a ticket number or folder name.
// Split at grapheme boundaries so punctuation, accents and emoji stay intact.
function suffixStart(text: string, kind: "name" | "file") {
  // The file tree and editor tabs need space for a compound extension
  // and its preceding identifier, e.g. "a.test.ts" versus "b.test.ts".
  const budget = kind === "file" ? 10 : 7;
  if (!text || text.length <= 7 || !Intl.Segmenter || /[\r\n]/.test(text)) return 0;
  if (text.length < 14 && /^[ -~·]+$/.test(text)) return 0;
  const parts = (graphemes ??= new Intl.Segmenter()).segment(text);
  let start = text.length;
  for (let width = 0; start && width < budget;) {
    const { index, segment } = parts.containing(start - 1);
    start = index;
    if (width >= 3 && /^[\s·_–—-]$/.test(segment)) break;
    width += /^[ -~]$/.test(segment) ? 1 : 2;
  }
  return start;
}

// Only CSS clips the middle. Quick switch, previews and assistive technology
// still get the original text, including any literal ellipsis in a label.
export function setCompactLabel(node: HTMLElement, text: string, kind: "name" | "file" = "name") {
  if (node.textContent === text) return;
  const split = suffixStart(text, kind);
  node.classList.toggle("compactLabel", !!split);
  if (!split) {
    node.textContent = text;
    return;
  }
  const head = document.createElement("span");
  const tail = document.createElement("span");
  head.textContent = text.slice(0, split);
  tail.textContent = text.slice(split);
  node.replaceChildren(head, tail);
}
