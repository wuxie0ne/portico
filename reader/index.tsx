import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { AnnotationPanel } from "@plannotator/ui/components/AnnotationPanel";
import { AnnotationToolstrip } from "@plannotator/ui/components/AnnotationToolstrip";
import { DocumentContents } from "@plannotator/ui/components/DocumentContents";
import { LocalLinkMatchContext } from "@plannotator/ui/components/LocalLinkContext";
import { ThemeProvider, useTheme } from "@plannotator/ui/components/ThemeProvider";
import { Viewer, type ViewerHandle } from "@plannotator/ui/components/Viewer";
import { configurePlannotatorUI } from "@plannotator/ui/configure";
import { ScrollViewportProvider } from "@plannotator/ui/hooks/useScrollViewport";
import type { Annotation, EditorMode, InputMethod } from "@plannotator/ui/types";
import { tocHeadings } from "@plannotator/ui/utils/annotationHelpers";
import { exportAnnotations, parseMarkdownToBlocks } from "@plannotator/ui/utils/parser";
import { buildQuestionPanelRows, upsertQuestionAnswerAnnotation } from "@plannotator/ui/utils/questionAnswers";
import { useReadingPosition } from "./position.ts";
import { conversationFind } from "../frontend/workspace/conversation-find.ts";
import { stroke } from "../frontend/keyboard/bindings.ts";
import { usePending } from "./pending.ts";
import { connectReader } from "./protocol.ts";
import { ConversationOutline } from "./outline.tsx";
import { LiveReply, conversationFeedback, extend, livePassage, promptCard, restorePassage, spanOf, type LiveHandle } from "./conversation.tsx";
import { readerMarkdown } from "../frontend/workspace/reader-markdown.ts";
import { remainingNotes } from "../frontend/workspace/reader-thread.ts";
import type { ReaderChange, ReaderPlace } from "../frontend/transport/reader.ts";
import "./index.css";
import "./conversation.css";

type Review = Parameters<Parameters<typeof connectReader>[0]>[0];
const MarkdownDiff = lazy(() => import("@plannotator/ui/components/MarkdownDiff")
  .then(module => ({ default: module.MarkdownDiff })));
const localLink = (href: string) => !href.trim().startsWith("#");
const diffConfig = { scanLimit: 2000, timeout: 100 };

// The reader owns no accounts, network destinations or persistent state.
// Only the parent can turn a finished comment into a message to a harness.
function configure(zh: boolean) {
  const author = "Portico";
  const memory = new Map<string, string>();
  configurePlannotatorUI({
    identityProvider: {
      getIdentity: () => author,
      isCurrentUser: name => name === author,
      isEditable: () => false,
    },
    storageBackend: {
      getItem: key => memory.get(key) ?? null,
      setItem: (key, value) => memory.set(key, value),
      removeItem: key => memory.delete(key),
    },
    serverSync: () => {},
    draftTransport: {
      load: async () => ({ data: null, generation: null }),
      save: async () => {},
      remove: async () => {},
    },
    docPreviewFetcher: async () => null,
    imageSrcResolver: () => "",
    uploadTransport: { upload: async () => { throw Error(zh ? "此视图无法上传图片" : "Uploads unavailable"); } },
    diagramRemoteLoads: false,
    deferOffscreenCodeHighlight: true,
    usageCount: false,
    richCopy: true,
    webmcp: { enabled: false },
    skillCatalogTransport: async () => [],
    skillContentTransport: async () => null,
    skillReferenceExport: false,
    touchSelectionToolbar: true,
    visibleCommentDrafts: true,
    commentCard: { pane: "#readerScroll", bounds: "#readerScroll" },
    globalCommentLabels: zh
      ? { label: "总体批注", type: "总体批注", addTitle: "添加总体批注", placeholder: "对整篇文档的意见…" }
      : { label: "Global comment", addTitle: "Add global comment", placeholder: "Comment on the whole document…" },
  });
}

function Reader({ text, name, draft, language, update, resumePending, thread, subscribe, replaced, layout }: Review) {
  const zh = language === "zh-CN";
  const { theme, setTheme } = useTheme();
  const [grid, setGrid] = useState(false);
  const [wide, setWide] = useState(false);
  const [compact, setCompact] = useState(innerWidth < 820);
  const viewer = useRef<ViewerHandle>(null);
  const { pending, list, captureEdit, resume, saved, missing, dismissMissing } = usePending(viewer, draft.pending);
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  const [book, setBook] = useState(() => thread ? extend(undefined, thread.turns) : undefined);
  const [revision, setRevision] = useState(0);
  const [truncated, setTruncated] = useState(thread?.truncated);
  const live = useRef<LiveHandle>(null);
  const [liveTitles, setLiveTitles] = useState<string[]>([]);
  const passage = useRef<ReturnType<typeof livePassage>>(undefined);
  const destination = useRef<ReaderPlace>(undefined);
  const blocks = useMemo(() => book?.blocks ?? parseMarkdownToBlocks(readerMarkdown(text)), [book, text]);
  const headings = useMemo(() => tocHeadings(blocks, 4), [blocks]);
  const canNavigate = !!book || !!headings.length;
  const [annotations, setAnnotations] = useState(draft.annotations as Annotation[]);
  const [inputMethod, setInputMethod] = useState<InputMethod>("drag");
  const [mode, setMode] = useState<EditorMode>("selection");
  const questions = useMemo(() => buildQuestionPanelRows(blocks, annotations), [blocks, annotations]);
  const [selected, select] = useState<string | null>(null);
  const [unanchored, setUnanchored] = useState<Set<string>>(new Set());
  const [reopenEdit, setReopenEdit] = useState<{id: string; text: string}>();
  const [outline, setOutline] = useState(() => canNavigate && innerWidth >= 1060);
  const [comments, setComments] = useState(() => !!saved?.edit || (innerWidth >= 820 && (!book || !!annotations.length)));
  const feedback = useMemo(() => {
    if (!annotations.length) return "";
    return book ? conversationFeedback(book, annotations, name, zh)
      : exportAnnotations(blocks, annotations, [], name, "document");
  }, [annotations, book, blocks, name, zh]);
  const [copyState, setCopyState] = useState("");
  const findHost = useRef<HTMLDivElement>(null);
  const finder = useRef<ReturnType<typeof conversationFind>>(null);
  const findKey = useRef("");

  function closeOverlays() {
    if (innerWidth < 820) {
      setComments(false);
      setOutline(false);
    }
  }
  useLayoutEffect(() => {
    if (!viewport || !findHost.current) return;
    const find = conversationFind({
      host: findHost.current, viewport, zh: () => zh, onJump: closeOverlays,
      questions: ".readerQuestion > div",
      answers: '[data-block-id]:not([data-block-type="directive"]), .readerStreamingText',
    });
    finder.current = find;
    const mac = /Mac|iPad|iPhone/.test(navigator.platform);
    const search = (event: KeyboardEvent) => {
      if (!findKey.current || event.defaultPrevented || stroke(event, mac) !== findKey.current ||
          document.querySelector(":popover-open") || !(event.target instanceof Element)) return;
      if (event.target.closest("input, textarea, select, [contenteditable]") &&
          !findHost.current?.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) find.open();
    };
    window.addEventListener("keydown", search, true);
    return () => {
      window.removeEventListener("keydown", search, true);
      find.dispose();
      finder.current = null;
    };
  }, [viewport, zh]);

  const receive = useEffectEvent((change: ReaderChange) => {
    if (change.findKey !== undefined) {
      findKey.current = change.findKey;
      return;
    }
    if (change.place) {
      destination.current = change.place;
      if (ready) switchView();
      return;
    }
    if (change.replace) {
      // Only this frame can see a selection or a comment that has not yet
      // reached the parent. Never reuse marks across a changed prefix.
      const reading = !position.current.following || !document.getSelection()?.isCollapsed ||
        !findHost.current?.hidden || document.querySelector("[data-comment-popover]");
      if (!viewport || pending || annotations.length || (reading && !change.explicit)) {
        replaced(false);
        return;
      }
      const next = extend(undefined, change.replace.turns);
      passage.current = undefined;
      replaced(true);
      flushSync(() => {
        setRevision(value => value + 1);
        setTruncated(change.replace!.truncated);
        setBook(next);
        select(null);
        setUnanchored(new Set());
      });
      viewport.scrollTop = viewport.scrollHeight;
      scroll(viewport);
      return;
    }
    if (change.find !== undefined) {
      if (change.find) finder.current?.open();
      else finder.current?.close();
      return;
    }
    if (change.resume) {
      const field = document.querySelector<HTMLTextAreaElement>("[data-comment-popover] textarea, #readerList textarea");
      if (field && field.getClientRects().length) {
        // Plannotator can keep its editor mounted beyond the viewport.
        // Use the card's own return action until focus also reveals it.
        document.querySelector<HTMLButtonElement>("button.pn-cbox-back[data-popover-layer]")?.click();
        field.focus({ preventScroll: true });
        if (list.current?.contains(field)) field.scrollIntoView({ block: "nearest" });
      }
      else resumeComment();
      return;
    }
    if (change.received) {
      const keep = remainingNotes(annotations, change.received);
      for (const note of annotations) {
        if (keep.includes(note)) continue;
        if (note.id === pending?.edit?.id) {
          keep.push(note);
          continue;
        }
        viewer.current?.removeHighlight(note.id);
        if (selected === note.id) select(null);
      }
      setAnnotations(keep);
      if (!keep.length && !pending) setComments(false);
      return;
    }
    live.current?.receive(change);
  });
  useLayoutEffect(() => subscribe?.(change => receive(change)), [subscribe]);
  useLayoutEffect(() => {
    if (passage.current && book && viewport) restorePassage(viewport, book, passage.current);
    passage.current = undefined;
  }, [book, viewport]);

  // The parent reveals the frame only after the first successful render.
  // Restoring before layout would clamp a saved position to zero.
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    if (!viewport || ready) return;
    const observer = new ResizeObserver(() => {
      if (!viewport.clientHeight || !viewport.clientWidth) return;
      observer.disconnect();
      setCompact(innerWidth < 820);
      setOutline(canNavigate && innerWidth >= 1060);
      setComments(!!saved?.edit || (innerWidth >= 820 && (!thread || !!annotations.length)));
      setReady(true);
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [viewport, annotations.length, canNavigate, ready, thread]);

  // The parent may acknowledge delivery after mount but before the first
  // visible layout. Restore only the marks that survived that receipt.
  const restoreMarks = useEffectEvent(() => viewer.current?.applySharedAnnotations(annotations));
  useLayoutEffect(() => {
    if (viewport && ready) restoreMarks();
  }, [viewport, ready]);
  const { latest, saved: position, scroll, visit } = useReadingPosition(viewport, ready, thread, book, draft, update);

  function switchView() {
    const point = destination.current;
    destination.current = undefined;
    if (!point || !viewport?.clientHeight || !book || truncated || pending ||
        !document.getSelection()?.isCollapsed || !findHost.current?.hidden ||
        document.querySelector("[data-comment-popover]")) return;
    visit(point);
  }
  useLayoutEffect(() => {
    if (ready) switchView();
  }, [ready]);

  // Only docked panels change the space available for the outer composer.
  // A phone drawer overlays the article without moving the input underneath.
  useLayoutEffect(() => {
    if (!thread || !ready || !viewport) return;
    layout(compact ? 0 : viewport.offsetLeft, compact ? 0 : innerWidth - viewport.offsetLeft - viewport.offsetWidth);
  }, [thread, ready, viewport, layout, compact, outline, comments]);

  useLayoutEffect(() => {
    if (ready && viewport) update({ annotations, feedback, pending, ...position.current, scrollTop: viewport.scrollTop });
  }, [annotations, feedback, pending, viewport, update, ready, position]);

  useEffect(() => {
    // A docked reader can grow into the full workspace without remounting
    // the document or interrupting an in-progress selection.
    const side = matchMedia("(min-width: 820px)");
    const both = matchMedia("(min-width: 1060px)");
    const resize = () => {
      setCompact(!side.matches);
      setComments(side.matches && (!thread || !!list.current?.querySelector("[data-annotation-id]")));
      setOutline(both.matches && canNavigate);
    };
    for (const query of [side, both]) query.addEventListener("change", resize);
    return () => {
      for (const query of [side, both]) query.removeEventListener("change", resize);
    };
  }, [canNavigate, list, thread]);

  const requested = useRef(resumePending);
  const showComments = useCallback(() => {
    if (innerWidth < 1060) setOutline(false);
    setComments(true);
  }, []);
  function resumeComment() {
    if (pending?.edit) {
      showComments();
      setReopenEdit(pending.edit);
    } else resume(pending?.boxes.at(-1));
  }
  useEffect(() => {
    if (!ready || !requested.current) return;
    requested.current = false;
    resumeComment();
  }, [ready]);

  function returnToText() {
    closeOverlays();
    viewport?.focus({ preventScroll: true });
  }
  const navigate = useCallback((id: string | number) => {
    returnToText();
    const target = typeof id === "number" ? '[data-question="' + id + '"]' : '[data-block-id="' + CSS.escape(id) + '"]';
    viewport?.querySelector(target)?.scrollIntoView({ block: "start" });
  }, [viewport]);
  const add = useCallback((annotation: Annotation) => {
    const note = book && viewport ? spanOf(viewport, annotation) : annotation;
    setAnnotations(list => [...list, note]);
    select(annotation.id);
    if (innerWidth >= 820) showComments();
  }, [book, viewport, showComments]);
  const remove = useCallback((id: string) => {
    viewer.current?.removeHighlight(id);
    setAnnotations(list => list.filter(a => a.id !== id));
    select(current => current === id ? null : current);
  }, []);
  const edit = useCallback((id: string, changes: Partial<Annotation>) => {
    setAnnotations(list => list.map(a => a.id === id ? { ...a, ...changes } : a));
  }, []);
  function jump(id: string) {
    returnToText();
    select(id);
    // The Viewer scrolls on selection *changes*. Re-clicking the current
    // card after reading further must also reveal that exact occurrence.
    const key = CSS.escape(id);
    const mark = viewport?.querySelector(`[data-highlight-id="${key}"],[data-bind-id="${key}"]`);
    const annotation = annotations.find(a => a.id === id);
    const block = annotation?.blockId && !unanchored.has(id)
      ? viewport?.querySelector(`[data-block-id="${CSS.escape(annotation.blockId)}"]`) : null;
    (mark ?? block)?.scrollIntoView({ block: "center" });
  }
  // Pending words still reach the parent on every edit, even though the
  // document and its marks have not changed. Keep that path off the Viewer.
  // Viewer scopes drafts to the first 120 characters by default. Short
  // conversations grow through that boundary. This frame has its own store,
  // so keep the scope stable until Viewer offers an explicit draft scope.
  const documentView = useMemo(() =>
    <Viewer ref={viewer} maxWidth={null} blocks={blocks} markdown={book?.markdown ?? text} annotations={annotations}
      sourceInfo={book ? "" : undefined}
      renderDirectiveBlock={book ? block => promptCard(book, block, zh) : undefined}
      selectedAnnotationId={selected} onAddAnnotation={add}
      onEditAnnotation={edit} onDeleteAnnotation={remove}
      onSelectAnnotation={id => {
        select(id);
        if (id) showComments();
      }}
      onRestoreReport={report => setUnanchored(new Set(report.unanchored))}
      onAnswerQuestion={(blockId, answer, key) =>
        setAnnotations(list => upsertQuestionAnswerAnnotation(list, blockId, answer, key))}
      hideDocumentActions={!!book}
      annotationHeader={compact && !book ? { onInputMethodChange: setInputMethod, onModeChange: setMode } : undefined}
      inputMethod={inputMethod} mode={mode} taterMode={false} gridEnabled={grid}
      allowImages={false} disableCodePathValidation copyLabel={zh ? "复制全文" : "Copy plan"}
      resolveLocalLink={() => ({kind: "unavailable", title: zh ? "审阅快照不打开链接" : "Links are unavailable in this snapshot"})}
    />,
    [blocks, book, text, annotations, zh, selected, add, edit, remove, compact, inputMethod, mode, grid, showComments]);
  const hint = zh ? "选中文字即可批注" : "Select text to comment";
  return <LocalLinkMatchContext.Provider value={localLink}>
    <header id="readerTools" data-thread={book ? "" : undefined}>
      {canNavigate && <button id="readerContents" aria-expanded={outline} onClick={() => {
        setOutline(!outline);
        if (innerWidth < 1060) setComments(false);
      }}>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
          <path d="M1 2h10v2H1zm0 3h7v2H1zm0 3h5v2H1z"/>
        </svg>{zh ? "目录" : "Contents"}
      </button>}
      {book && <div id="readerActions">
        <AnnotationToolstrip showHelpLink={false} compact iconOnly={compact}
          inputMethod={inputMethod} onInputMethodChange={setInputMethod}
          mode={mode} onModeChange={setMode}/>
      </div>}
      {pending && (!book || !annotations.length) && <div id="readerPending">
        <button onClick={resumeComment}>{zh ? "继续编辑" : "Resume"}</button>
      </div>}
      {book && <button id="readerGlobal" title={zh ? "添加总体批注" : "Add global comment"}
        aria-label={zh ? "添加总体批注" : "Add global comment"}
        onClick={event => viewer.current?.openGlobalComment?.(event.currentTarget)}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
          <path d="M2 2.5h12V12H7l-4.5 2v-2H2zM8 4.5v5.4M5.3 7.2h5.4"/>
        </svg><span>{zh ? "总体批注" : "Global comment"}</span>
      </button>}
      <button id="readerComments" aria-expanded={comments} onClick={() => {
        setComments(!comments);
        if (innerWidth < 1060) setOutline(false);
      }}>
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
          <path d="M2 3h12v8H9l-3 3v-3H2ZM5 6h6M5 8h4"/>
        </svg>{zh ? "批注" : "Annotations"}{book && annotations.length > 0 ? " · " + annotations.length : ""}
      </button>
      <button popoverTarget="readerOptions" id="readerMenu" onClick={() => setCopyState("")}>
        <svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" aria-hidden="true">
          <path d="M1 3h12M1 7h12M1 11h12"/>
        </svg>{zh ? "选项" : "Options"}
      </button>
      <div id="readerOptions" popover="auto">
        {book && <button onClick={async () => {
          const copied = await viewer.current?.copyDocument?.();
          setCopyState(copied ? (zh ? "已复制" : "Copied") : (zh ? "复制失败" : "Copy failed"));
        }}>{copyState || (zh ? "复制全部回复" : "Copy all replies")}</button>}
        {book && <button aria-pressed={!outline && !comments} onClick={() => {
          const restore = !outline && !comments;
          setOutline(restore);
          setComments(restore && !!annotations.length && innerWidth >= 1060);
        }}>{zh ? "专注" : "Focus"}</button>}
        <button aria-pressed={grid} onClick={() => setGrid(!grid)}>{zh ? "网格背景" : "Grid"}</button>
        <button aria-pressed={wide} onClick={() => setWide(!wide)}>{zh ? "宽版" : "Wide"}</button>
        <button aria-pressed={theme === "dark"} onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
          {zh ? "深色模式" : "Dark mode"}
        </button>
      </div>
    </header>
    {book && <div ref={findHost} hidden/>}
    {missing && <div id="readerRecovery">
      <span>{zh ? "未找到批注位置，请复制草稿" : "Anchor unavailable. Copy your draft before discarding."}</span>
      <textarea readOnly value={missing.text}/>
      <button onClick={dismissMissing}>{zh ? "丢弃这条草稿" : "Discard draft"}</button>
    </div>}
    <div id="readerBody" data-thread={book ? "" : undefined}>
      {outline && <div id="readerOutline">
        {book ? <ConversationOutline book={book} liveTitles={liveTitles} viewport={viewport} zh={zh} jump={navigate}/>
          : <DocumentContents blocks={blocks} annotations={annotations} scrollViewport={viewport} onNavigate={returnToText}/>}
      </div>}
      <main id="readerScroll" data-grid={grid} data-wide={wide} ref={setViewport} tabIndex={0} aria-label={name}
        onScroll={event => scroll(event.currentTarget)}>
        {/* The position observer needs a stable page across history trims. */}
        <div id="readerPage">
          <ScrollViewportProvider key={revision} viewport={viewport}>
            {!compact && !book && <div id="readerModes">
              <AnnotationToolstrip showHelpLink={false} inputMethod={inputMethod} onInputMethodChange={setInputMethod}
                mode={mode} onModeChange={setMode}/>
              <button id="readerHelp" popoverTarget="readerHelpText">{zh ? "如何批注？" : "how does this work?"}</button>
              <div id="readerHelpText" popover="auto">
                <p>{zh ? "用 Select 拖选文字，或用 Pinpoint 点选段落。" : "Drag to select text or use Pinpoint to choose a block."}</p>
                <p>{zh ? "Markup 显示浮动工具条。选择 Comment、Redline 或 Label 后，选段即可直接写评论、标记删除或添加标签。" : "Markup shows a floating toolbar. Switch to Comment, Redline or Label to use that action on each selection."}</p>
              </div>
              <div id="readerView">
                <button aria-pressed={wide} onClick={() => setWide(!wide)}>{zh ? "宽版" : "Wide"}</button>
                <button aria-pressed={!outline && !comments} onClick={() => {
                  const restore = !outline && !comments;
                  setOutline(restore && canNavigate && innerWidth >= 1060);
                  setComments(restore);
                }}>{zh ? "专注" : "Focus"}</button>
              </div>
            </div>}
            {/* readerPage controls the width of both the toolbar and the document. */}
            {truncated && <p className="readerHistoryLimit">{zh ? "早期内容已省略" : "Earlier messages omitted"}</p>}
            {documentView}
            {book && <LiveReply ref={live} outline={setLiveTitles} index={book.sections.length + 1} zh={zh} viewport={viewport}
              commit={turns => {
                if (viewport && !position.current.following) passage.current = livePassage(viewport);
                setBook(current => extend(current, turns));
              }}/>}
          </ScrollViewportProvider>
        </div>
      </main>
      {book && <button id="readerLatest" hidden ref={latest} onClick={() => {
        if (viewport) viewport.scrollTop = viewport.scrollHeight;
      }}>↓ {zh ? "最新消息" : "Latest"}</button>}
      {/* Capture the text during bubbling. A state update during capture can
          restore the controlled textarea before the card receives onChange. */}
      <div id="readerList" hidden={!comments} ref={list} data-resume-edit={pending?.edit ? "" : undefined}
        onInput={event => captureEdit(event.target)}>
        <AnnotationPanel isOpen presentation="embedded" sharingEnabled={false}
          annotations={annotations} blocks={blocks} selectedId={selected}
          reopenEdit={pending?.edit ? reopenEdit : undefined} questionRows={questions}
          onSelectQuestion={row => {
            returnToText();
            if (row.blockId) viewport?.querySelector(`[data-block-id="${CSS.escape(row.blockId)}"]`)?.scrollIntoView({ block: "center" });
          }}
          emptyHint={hint} unanchoredIds={unanchored}
          onSelect={jump} onDelete={remove} onEdit={edit}
        />
      </div>
    </div>
  </LocalLinkMatchContext.Provider>;
}

// Start only the Latin faces while the frame waits for its first document.
// A late font swap would lay out every block again. Never wait on a font
// before accepting a document or displaying it with the system fallback.
for (const family of ["Inter Variable", "Geist Mono Variable"]) {
  void document.fonts.load('15px "' + family + '"', "a").catch(() => {});
}

connectReader(review => {
  const zh = review.language === "zh-CN";
  configure(zh);
  document.documentElement.classList.toggle("pn-os-linux", navigator.platform.startsWith("Linux"));
  const host = document.getElementById("root")!;
  const root = createRoot(host, { onUncaughtError: review.failed });
  flushSync(() => root.render(
    <ThemeProvider defaultTheme={review.dark ? "dark" : "light"}>
      {review.original === undefined ? <Reader {...review}/> : <>
        <header id="readerVersions">{review.baseline}</header>
        <main id="readerDiff">
          <Suspense fallback={<p role="status">{zh ? "正在比较版本…" : "Comparing revisions…"}</p>}>
            <MarkdownDiff originalMarkdown={review.original} modifiedMarkdown={review.text}
              ariaLabel={zh ? "文档差异" : "Document changes"} diffConfig={diffConfig}
              onLinkClick={() => {}}/>
          </Suspense>
        </main>
      </>}
    </ThemeProvider>
  ));
});
