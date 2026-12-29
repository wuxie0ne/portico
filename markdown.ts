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

export function render(
  target: HTMLElement,
  source: string,
  path: string,
  open: (path: string) => void,
) {
  target.innerHTML = md.render(source);
  target.onclick = (event) => {
    if (!(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>("a[data-project]");
    if (!link) return;
    event.preventDefault();
    const destination = projectPath(path, link.dataset.project ?? "");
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
