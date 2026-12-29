import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { usePending } from "./pending.ts";
import { connectReader } from "./protocol.ts";
import "./index.css";

type Review = Parameters<Parameters<typeof connectReader>[0]>[0];
const MarkdownDiff = lazy(() => import("@plannotator/ui/components/MarkdownDiff")
  .then(module => ({ default: module.MarkdownDiff })));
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

function Reader({ text, name, draft, language, update, resumePending }: Review) {
  const zh = language === "zh-CN";
  const { theme, setTheme } = useTheme();
  const [grid, setGrid] = useState(false);
  const [wide, setWide] = useState(false);
  const [compact, setCompact] = useState(innerWidth < 820);
  const viewer = useRef<ViewerHandle>(null);
  const { pending, list, captureEdit, resume, saved, missing, dismissMissing } = usePending(viewer, draft.pending);
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  const blocks = useMemo(() => parseMarkdownToBlocks(text), [text]);
  const headings = useMemo(() => tocHeadings(blocks, 4), [blocks]);
  const [annotations, setAnnotations] = useState(draft.annotations as Annotation[]);
  const [inputMethod, setInputMethod] = useState<InputMethod>("drag");
  const [mode, setMode] = useState<EditorMode>("selection");
  const questions = useMemo(() => buildQuestionPanelRows(blocks, annotations), [blocks, annotations]);
  const [selected, select] = useState<string | null>(null);
  const [unanchored, setUnanchored] = useState<Set<string>>(new Set());
  const [reopenEdit, setReopenEdit] = useState<{id: string; text: string}>();
  const [outline, setOutline] = useState(() => headings.length > 0 && innerWidth >= 1060);
  const [comments, setComments] = useState(() => !!saved?.edit || innerWidth >= 820);
  const feedback = useMemo(() => annotations.length
    ? exportAnnotations(blocks, annotations, [], name, "document")
    : "", [annotations, blocks, name]);

  // The parent reveals the frame only after the first successful render.
  // Restoring before layout would clamp a saved position to zero.
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    if (!viewport || ready) return;
    const observer = new ResizeObserver(() => {
      if (!viewport.clientHeight || !viewport.clientWidth) return;
      observer.disconnect();
      setCompact(innerWidth < 820);
      setOutline(headings.length > 0 && innerWidth >= 1060);
      setComments(!!saved?.edit || innerWidth >= 820);
      setReady(true);
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [viewport, draft, headings, ready]);

  useLayoutEffect(() => {
    if (!viewport || !ready) return;
    viewer.current?.applySharedAnnotations(draft.annotations as Annotation[]);
    viewport.scrollTop = draft.scrollTop;
  }, [viewport, draft, ready]);

  useLayoutEffect(() => {
    if (ready && viewport) update({ annotations, feedback, pending, scrollTop: viewport.scrollTop });
  }, [annotations, feedback, pending, viewport, update, ready]);

  useEffect(() => {
    // A docked reader can grow into the full workspace without remounting
    // the document or interrupting an in-progress selection.
    const side = matchMedia("(min-width: 820px)");
    const both = matchMedia("(min-width: 1060px)");
    const resize = () => {
      setCompact(!side.matches);
      setComments(side.matches);
      setOutline(both.matches && headings.length > 0);
    };
    for (const query of [side, both]) query.addEventListener("change", resize);
    return () => {
      for (const query of [side, both]) query.removeEventListener("change", resize);
    };
  }, [headings]);

  const requested = useRef(resumePending);
  function resumeComment() {
    if (pending?.edit) {
      setComments(true);
      setReopenEdit(pending.edit);
    } else resume(pending?.boxes.at(-1));
  }
  useEffect(() => {
    if (!ready || !requested.current) return;
    requested.current = false;
    resumeComment();
  }, [ready]);

  function returnToText() {
    if (innerWidth < 820) {
      setComments(false);
      setOutline(false);
    }
    viewport?.focus({ preventScroll: true });
  }
  function add(annotation: Annotation) {
    setAnnotations(list => [...list, annotation]);
    select(annotation.id);
    if (innerWidth >= 820) {
      if (innerWidth < 1060) setOutline(false);
      setComments(true);
    }
  }
  function remove(id: string) {
    viewer.current?.removeHighlight(id);
    setAnnotations(list => list.filter(a => a.id !== id));
    if (selected === id) select(null);
  }
  function edit(id: string, changes: Partial<Annotation>) {
    setAnnotations(list => list.map(a => a.id === id ? { ...a, ...changes } : a));
  }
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
  const hint = zh ? "选中文字即可批注" : "Select text to comment";
  return <LocalLinkMatchContext.Provider value={href => !href.trim().startsWith("#")}>
    <header id="readerTools">
      {!!headings.length && <button id="readerContents" aria-expanded={outline} onClick={() => {
        setOutline(!outline);
        if (innerWidth < 1060) setComments(false);
      }}>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
          <path d="M1 2h10v2H1zm0 3h7v2H1zm0 3h5v2H1z"/>
        </svg>{zh ? "目录" : "Contents"}
      </button>}
      {pending && <div id="readerPending">
        <button onClick={resumeComment}>{zh ? "继续编辑" : "Resume"}</button>
      </div>}
      <button id="readerComments" aria-expanded={comments} onClick={() => {
        setComments(!comments);
        if (innerWidth < 1060) setOutline(false);
      }}>
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
          <path d="M2 3h12v8H9l-3 3v-3H2ZM5 6h6M5 8h4"/>
        </svg>{zh ? "批注" : "Annotations"}
      </button>
      <button popoverTarget="readerOptions" id="readerMenu">
        <svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor" aria-hidden="true">
          <path d="M1 3h12M1 7h12M1 11h12"/>
        </svg>{zh ? "选项" : "Options"}
      </button>
      <div id="readerOptions" popover="auto">
        <button aria-pressed={grid} onClick={() => setGrid(!grid)}>{zh ? "网格背景" : "Grid"}</button>
        <button aria-pressed={wide} onClick={() => setWide(!wide)}>{zh ? "宽版" : "Wide"}</button>
        <button aria-pressed={theme === "dark"} onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
          {zh ? "深色模式" : "Dark mode"}
        </button>
      </div>
    </header>
    {missing && <div id="readerRecovery">
      <span>{zh ? "未找到批注位置，请复制草稿" : "Anchor unavailable. Copy your draft before discarding."}</span>
      <textarea readOnly value={missing.text}/>
      <button onClick={dismissMissing}>{zh ? "丢弃这条草稿" : "Discard draft"}</button>
    </div>}
    <div id="readerBody">
      {outline && <div id="readerOutline">
        <DocumentContents blocks={blocks} annotations={annotations} scrollViewport={viewport} onNavigate={returnToText}/>
      </div>}
      <main id="readerScroll" data-grid={grid} data-wide={wide} ref={setViewport} tabIndex={0} aria-label={name}
        onScroll={event => ready && update({ scrollTop: event.currentTarget.scrollTop })}>
        <ScrollViewportProvider viewport={viewport}>
          <div id="readerPage">
            {!compact && <div id="readerModes">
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
                  setOutline(restore && headings.length > 0 && innerWidth >= 1060);
                  setComments(restore);
                }}>{zh ? "专注" : "Focus"}</button>
              </div>
            </div>}
            {/* readerPage controls the width of both the toolbar and the document. */}
            <Viewer ref={viewer} maxWidth={null} blocks={blocks} markdown={text} annotations={annotations}
              selectedAnnotationId={selected} onAddAnnotation={add}
              onEditAnnotation={edit} onDeleteAnnotation={remove}
              onSelectAnnotation={id => {
                select(id);
                if (id) setComments(true);
              }}
              onRestoreReport={report => setUnanchored(new Set(report.unanchored))}
              onAnswerQuestion={(blockId, answer, key) =>
                setAnnotations(list => upsertQuestionAnswerAnnotation(list, blockId, answer, key))}
              annotationHeader={compact ? { onInputMethodChange: setInputMethod, onModeChange: setMode } : undefined}
              inputMethod={inputMethod} mode={mode} taterMode={false} gridEnabled={grid}
              allowImages={false} disableCodePathValidation copyLabel={zh ? "复制全文" : "Copy plan"}
              resolveLocalLink={() => ({kind: "unavailable", title: zh ? "审阅快照不打开链接" : "Links are unavailable in this snapshot"})}
            />
          </div>
        </ScrollViewportProvider>
      </main>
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

connectReader(review => {
  const zh = review.language === "zh-CN";
  configure(zh);
  document.documentElement.classList.toggle("pn-os-linux", navigator.platform.startsWith("Linux"));
  const host = document.getElementById("root")!;
  const root = createRoot(host, {
    onUncaughtError: () => {
      host.textContent = zh ? "无法显示文档，请返回讨论后重试。" : "Unable to display the document. Return to the thread and try again.";
    },
  });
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
