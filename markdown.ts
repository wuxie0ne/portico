import MarkdownIt from "markdown-it";

const md = new MarkdownIt({ html: false, linkify: false, maxNesting: 32 });
// Never give the browser a local href. Project links are resolved against
// the originating file and opened via the same host's confined file API.
md.disable("image");
const external = /^https?:\/\//i;
md.validateLink = (url: string) =>
  external.test(url) || !/^(?:[a-z][\w+.-]*:|[/\\#])/i.test(url);
md.renderer.rules.link_open = (tokens, i, options, _env, self) => {
  const token = tokens[i];
  const href = String(token.attrGet("href") ?? "");
  if (external.test(href)) {
    token.attrSet("rel", "noopener noreferrer");
    token.attrSet("target", "_blank");
  } else {
    token.attrSet("data-project", href);
    token.attrSet("href", "#");
  }
  return self.renderToken(tokens, i, options);
};

function projectPath(path: string, href: string): string | undefined {
  if (!path.startsWith("/")) return;
  let relative: string;
  try {
    relative = decodeURIComponent(href.split(/[?#]/)[0]);
  } catch {
    return;
  }
  if (!relative || relative.startsWith("/") || relative.includes("\\") || relative.includes("\0"))
    return;
  const parts = path.split("/").slice(1, -1);
  for (const part of relative.split("/")) {
    if (part === "..") {
      if (!parts.length) return;
      parts.pop();
    } else if (part && part !== ".") parts.push(part);
  }
  if (parts.length) return "/" + parts.join("/");
}

const fileMarkdown = new MarkdownIt({ html: true, linkify: false, maxNesting: 32 });
const tags = new Set((
  "p div span h1 h2 h3 h4 h5 h6 hr br blockquote pre code strong b em i s del sub sup kbd mark " +
  "ul ol li table thead tbody tfoot tr th td details summary a img"
).split(" "));
type LoadImage = (path: string, image: HTMLImageElement) => Promise<void>;

function fileContent(source: string, path: string, load?: LoadImage) {
  // Template contents are inert, including resource URLs. Only fresh nodes
  // with explicitly selected attributes ever enter the workspace.
  const template = document.createElement("template");
  template.innerHTML = fileMarkdown.render(source);
  const images: (() => Promise<void>)[] = [];
  const folder = path.slice(0, path.lastIndexOf("/") + 1);
  function copy(input: Node, output: Node) {
    for (const child of input.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        output.appendChild(document.createTextNode(child.textContent ?? ""));
        continue;
      }
      if (!(child instanceof HTMLElement)) continue;
      const tag = child.localName;
      if (!tags.has(tag)) {
        if (!["script", "style", "iframe", "object"].includes(tag)) copy(child, output);
        continue;
      }
      if (child instanceof HTMLImageElement) {
        const src = child.getAttribute("src")?.trim() ?? "";
        const fallback = output.appendChild(document.createTextNode(child.alt || src));
        const file = projectPath(path, src);
        if (!load || !file || !file.startsWith(folder) || !md.validateLink(src) ||
            external.test(src) || !/\.(png|jpe?g|webp|gif|svg)$/i.test(file) ||
            file.slice(folder.length).split("/").some(part => part.startsWith(".")) ||
            images.length >= 32) continue;
        const image = new Image();
        image.alt = child.alt;
        const width = child.getAttribute("width") ?? "";
        if (/^\d{1,4}%?$/.test(width)) image.style.width = width.endsWith("%") ? width : width + "px";
        images.push(async () => {
          await load(file, image);
          fallback.replaceWith(image);
        });
        continue;
      }
      const el = output.appendChild(document.createElement(tag));
      const align = child.getAttribute("align") || child.style.textAlign;
      if (["left", "right", "center"].includes(align)) el.style.textAlign = align;
      if (child.title) el.title = child.title;
      if (el instanceof HTMLOListElement && child instanceof HTMLOListElement) el.start = child.start;
      if (el instanceof HTMLAnchorElement) {
        const href = child.getAttribute("href")?.trim() ?? "";
        if (external.test(href)) {
          el.href = href;
          el.rel = "noopener noreferrer";
          el.target = "_blank";
        } else if (href.startsWith("#") || (href && md.validateLink(href))) {
          el.href = "#";
          el.dataset.project = href;
        }
      }
      copy(child, el);
    }
  }
  const content = document.createDocumentFragment();
  copy(template.content, content);
  async function worker() {
    for (let job; (job = images.shift());) {
      try { await job(); } catch { /* Keep the alternative text. */ }
    }
  }
  for (let i = 0; i < 3; i++) void worker();
  return content;
}

export function render(
  target: HTMLElement,
  source: string,
  path: string,
  open: (path: string) => void,
  load?: LoadImage,
) {
  if (path) target.replaceChildren(fileContent(source, path, load));
  else target.innerHTML = md.render(source);
  target.onclick = (event) => {
    if (!(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>("a[data-project]");
    if (!link) return;
    event.preventDefault();
    const href = link.dataset.project ?? "";
    if (href.startsWith("#")) {
      let fragment;
      try { fragment = decodeURIComponent(href.slice(1)); } catch { return; }
      for (const heading of target.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
        const slug = heading.textContent.trim().toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, "").replaceAll(" ", "-");
        if (slug === fragment) {
          heading.scrollIntoView({ block: "start" });
          break;
        }
      }
      return;
    }
    const destination = projectPath(path, href);
    if (destination) open(destination);
  };
}

// Only resume at a top-level block confirmed by the Markdown parser. A blank
// line inside a list or fenced example doesn't end the surrounding block.
// References can change earlier links and CR normalization changes offsets.
export function renderAnswer(target: HTMLElement, source: string, firstLine?: number): number {
  const env = {};
  const tokens = md.parse(source, env);
  // The conversation reader can swap a streamed paragraph for its final
  // annotatable block without losing the line under the reader's eyes.
  if (firstLine !== undefined) {
    for (const token of tokens)
      if (token.map && token.tag && token.tag !== "ul" && token.tag !== "ol")
        token.attrSet("data-source-line", String(firstLine + token.map[0]));
  }
  target.innerHTML = md.renderer.render(tokens, md.options, env);
  if (source.length < 4096 || source.includes("]:") || source.includes("\r")) return 0;
  const last = tokens.findLast(token => token.level === 0 && token.map);
  if (!last?.map || !last.map[0] || last.tag.toUpperCase() !== target.lastElementChild?.tagName) return 0;
  let start = 0;
  for (let line = 0; line < last.map[0]; line++) {
    start = source.indexOf("\n", start) + 1;
    if (!start) return 0;
  }
  return source.slice(start - 2, start) === "\n\n" ? start : 0;
}
