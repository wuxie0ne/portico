import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { AnnotationPanel } from "@plannotator/ui/components/AnnotationPanel";
import { DocumentContents } from "@plannotator/ui/components/DocumentContents";
import { LocalLinkMatchContext } from "@plannotator/ui/components/LocalLinkContext";
import { ThemeProvider } from "@plannotator/ui/components/ThemeProvider";
import { Viewer, type ViewerHandle } from "@plannotator/ui/components/Viewer";
import { configurePlannotatorUI } from "@plannotator/ui/configure";
import { ScrollViewportProvider } from "@plannotator/ui/hooks/useScrollViewport";
import type { Annotation } from "@plannotator/ui/types";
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
    webmcp: { enabled: false },
    skillCatalogTransport: async () => [],
    skillContentTransport: async () => null,
    skillReferenceExport: false,
    clickAWord: false,
    touchSelectionToolbar: true,
    visibleCommentDrafts: true,
    commentCard: { pane: "#readerScroll", bounds: "#readerScroll" },
    globalCommentLabels: zh
      ? { label: "总体批注", type: "总体批注", addTitle: "添加总体批注", placeholder: "对整篇文档的意见…" }
      : { label: "General comment", addTitle: "Add general comment", placeholder: "Comment on the whole document…" },
  });
}

function Reader({ text, name, draft, language, update }: Review) {
  const zh = language === "zh-CN";
  const viewer = useRef<ViewerHandle>(null);
  const { pending, list, captureEdit, resume, saved, missing, dismissMissing } = usePending(viewer, draft.pending);
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  const blocks = useMemo(() => parseMarkdownToBlocks(text), [text]);
  const headings = useMemo(() => tocHeadings(blocks, 4), [blocks]);
  const [annotations, setAnnotations] = useState(draft.annotations as Annotation[]);
  const questions = useMemo(() => buildQuestionPanelRows(blocks, annotations), [blocks, annotations]);
  const [selected, select] = useState<string | null>(null);
  const [unanchored, setUnanchored] = useState<Set<string>>(new Set());
  const [reopenEdit, setReopenEdit] = useState<{id: string; text: string}>();
  const [outline, setOutline] = useState(() => headings.length > 2 && innerWidth >= 1060);
  const [comments, setComments] = useState(() => !!saved?.edit || (annotations.length > 0 && innerWidth >= 820));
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
      setOutline(headings.length > 2 && innerWidth >= 1060);
      setComments(!!saved?.edit || (draft.annotations.length > 0 && innerWidth >= 820));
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
    const compact = matchMedia("(max-width: 819px)");
    const collapse = () => {
      if (compact.matches) {
        setOutline(false);
        setComments(false);
      }
    };
    compact.addEventListener("change", collapse);
    return () => compact.removeEventListener("change", collapse);
  }, []);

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
      {headings.length > 0 && <button id="readerContents" aria-label={zh ? "目录" : "Contents"} aria-expanded={outline}
        onClick={() => {
          setOutline(!outline);
          if (innerWidth < 1060) setComments(false);
        }}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M1 3h2m2 0h10M1 8h2m2 0h10M1 13h2m2 0h10"/>
        </svg>
        <span>{zh ? "目录" : "Contents"}</span>
      </button>}
      {pending ? <div id="readerPending">
        <button onClick={() => {
          if (pending.edit) {
            setComments(true);
            setReopenEdit(pending.edit);
          } else resume(pending.boxes.at(-1));
        }}>{zh ? "继续编辑" : "Resume"}</button>
      </div> : <span>{hint}</span>}
      <button id="readerGlobal" aria-label={zh ? "总体批注" : "General comment"} onClick={event => {
        if (innerWidth < 820) returnToText();
        viewer.current?.openGlobalComment?.(event.currentTarget);
      }}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
          <path d="M1 4V2h14v2M8 2v12M5 14h6M13 8v5M10.5 10.5h5"/>
        </svg>
        <span>{zh ? "总体批注" : "General comment"}</span>
      </button>
      <button id="readerComments" aria-label={zh ? "批注" : "Comments"} aria-expanded={comments} onClick={() => {
        setComments(!comments);
        if (innerWidth < 1060) setOutline(false);
      }}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
          <path d="M2 3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H7l-4 2v-2a1 1 0 0 1-1-1z"/>
        </svg>
        <span>{zh ? "批注" : "Comments"}</span>
      </button>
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
      <main id="readerScroll" ref={setViewport} tabIndex={0} aria-label={name}
        onScroll={event => ready && update({ scrollTop: event.currentTarget.scrollTop })}>
        <ScrollViewportProvider viewport={viewport}>
          <Viewer ref={viewer} blocks={blocks} markdown={text} annotations={annotations}
            selectedAnnotationId={selected} onAddAnnotation={add}
            onEditAnnotation={edit} onDeleteAnnotation={remove}
            onSelectAnnotation={id => {
              select(id);
              if (id) setComments(true);
            }}
            onRestoreReport={report => setUnanchored(new Set(report.unanchored))}
            onAnswerQuestion={(blockId, answer, key) =>
              setAnnotations(list => upsertQuestionAnswerAnnotation(list, blockId, answer, key))}
            mode="comment" taterMode={false} gridEnabled={false} quickLabels={false}
            allowImages={false} hideDocumentActions disableCodePathValidation
            resolveLocalLink={() => ({kind: "unavailable", title: zh ? "审阅快照不打开链接" : "Links are unavailable in this snapshot"})}
          />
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
