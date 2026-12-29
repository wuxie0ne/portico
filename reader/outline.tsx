import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { turnTitle, type Conversation } from "./conversation.tsx";

// Follow the passage under the top of the viewport. The end of a short
// last section may never reach that line, even after an explicit jump.
function passage(viewport: HTMLElement, anchors: NodeListOf<HTMLElement>) {
  let first = 0, last = anchors.length - 1;
  if (viewport.scrollTop > 0 && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 2)
    return anchors[last];
  const top = viewport.getBoundingClientRect().top + Math.min(96, viewport.clientHeight * .22);
  while (first < last) {
    const mid = (first + last + 1) >>> 1;
    if (anchors[mid].getBoundingClientRect().top <= top) first = mid;
    else last = mid - 1;
  }
  return anchors[first];
}

export const ConversationOutline = memo(function ConversationOutline({ book, liveTitles, zh, jump, viewport }: {
  book: Conversation; liveTitles: string[]; zh: boolean;
  jump: (id: string | number) => void; viewport: HTMLElement | null;
}) {
  const nav = useRef<HTMLElement>(null);
  const [active, setActive] = useState(1);
  const heading = useRef<string | undefined>(undefined);
  const chosenAt = useRef<number | undefined>(undefined);
  const reveal = useCallback(() => {
    const root = nav.current, rail = root?.parentElement;
    if (!root || !rail) return;
    root.querySelector(".readerHeading[aria-current]")?.removeAttribute("aria-current");
    const sub = heading.current && root.querySelector('[data-heading="' + CSS.escape(heading.current) + '"]');
    if (sub) sub.setAttribute("aria-current", "location");
    const question = root.querySelector<HTMLElement>('[aria-current="step"]');
    const link = sub || question;
    if (!link || rail.matches(":focus-within, :hover")) return;
    const { top, bottom } = link.getBoundingClientRect();
    const bounds = rail.getBoundingClientRect();
    const reserve = sub && question ? question.offsetHeight : 0;
    if (top < bounds.top + reserve || bottom > bounds.bottom)
      rail.scrollTop += top - bounds.top - Math.max(reserve + 8, rail.clientHeight * .25);
  }, []);
  function choose(section: number, id?: string) {
    jump(id ?? section);
    // Several short turns can share the same final scroll position.
    // Honor a direct chapter choice until the reader actually moves.
    chosenAt.current = viewport?.scrollTop;
    const first = !id && book.sections[section - 1]?.blocks.find(block =>
      block.type === "heading" && (block.level ?? 1) <= 3);
    const firstNode = first && viewport?.querySelector('[data-block-id="' + CSS.escape(first.id) + '"]');
    heading.current = id ?? (firstNode && viewport &&
      firstNode.getBoundingClientRect().top < viewport.getBoundingClientRect().bottom ? first.id : undefined);
    setActive(section);
    reveal();
  }
  useLayoutEffect(() => {
    if (!viewport) return;
    const anchors = viewport.querySelectorAll<HTMLElement>(
      ".readerQuestion[data-question], [data-doc-text-root] :is(h1,h2,h3)[data-block-id]",
    );
    let previous: HTMLElement | undefined;
    function track() {
      if (chosenAt.current !== undefined) {
        if (chosenAt.current === viewport!.scrollTop) return;
        chosenAt.current = undefined;
        previous = undefined;
      }
      const node = passage(viewport!, anchors);
      if (!node || previous === node) return;
      previous = node;
      const id = node.dataset.blockId;
      heading.current = id;
      const section = id ? book.owners.get(id)?.section.index : Number(node.dataset.question);
      if (section) setActive(section);
      // Only the two heading links need to change within a long answer.
      reveal();
    }
    track();
    viewport.addEventListener("scroll", track);
    return () => viewport.removeEventListener("scroll", track);
  }, [book, viewport, liveTitles, reveal]);
  useLayoutEffect(reveal, [active, reveal]);

  const labels = book.sections.map(item => turnTitle(item, zh)).concat(liveTitles);
  return <nav className="readerQuestions" ref={nav} aria-label={zh ? "对话目录" : "Conversation contents"}>
    {labels.map((label, i) => <div key={i}>
      <button title={label} aria-current={active === i + 1 ? "step" : undefined} onClick={() => choose(i + 1)}>
        <span>{i + 1}</span><bdi>{label}</bdi>
      </button>
      {active === i + 1 && book.sections[i]?.blocks.filter(block => block.type === "heading" && (block.level ?? 1) <= 3)
        .map(block => <button className="readerHeading" data-heading={block.id} key={block.id} title={block.content}
          onClick={() => choose(i + 1, block.id)}><bdi>{block.content}</bdi></button>)}
    </div>)}
  </nav>;
});
