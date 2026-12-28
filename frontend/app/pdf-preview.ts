import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { pdfLayout, pdfLimit, readPDF, type PDFSource } from "../files/pdf.ts";
import { login } from "./auth.ts";
import { icon, localKey } from "./dom.ts";
import { setMessage, tr } from "./i18n.ts";

export function mountPDF(area: HTMLElement, source: PDFSource, signal: AbortSignal) {
  area.classList.add("pdfPreview");
  const notice = document.createElement("div");
  notice.className = "resourceNote pdfNotice";
  notice.role = "status";
  area.append(notice);
  if (source.size > pdfLimit) {
    setMessage(notice, "PDF 超过 32 MiB，请下载查看");
    return;
  }
  setMessage(notice, "正在加载 PDF…");
  let loading: PDFDocumentLoadingTask;
  let task: RenderTask;
  let observer: ResizeObserver;
  let generation = 0;

  function close() {
    ++generation;
    observer?.disconnect();
    task?.cancel();
    if (loading && !loading.destroyed) void loading.destroy().catch(() => {});
  }
  signal.addEventListener("abort", close, { once: true });

  async function open() {
    const data = await readPDF(source, signal);
    signal.throwIfAborted();
    const pdf = await import("/pdf.js");
    signal.throwIfAborted();
    pdf.GlobalWorkerOptions.workerSrc = "/pdf.worker.js";
    // The gateway embeds the worker's fonts, CMaps and image decoders.
    // Only the canvas renderer is used. No PDF scripting or link actions.
    loading = pdf.getDocument({
      data, cMapUrl: "/", standardFontDataUrl: "/", wasmUrl: "/", iccUrl: "/",
      useWorkerFetch: true, disableWorkerRendering: true, verbosity: 0,
      canvasMaxAreaInBytes: 16 << 20, maxImageSize: 32 << 20,
    });
    const doc = await loading.promise;
    signal.throwIfAborted();
    show(doc);
  }

  function show(doc: PDFDocumentProxy) {
    const bar = document.createElement("div");
    bar.className = "pdfBar";
    const view = document.createElement("div");
    view.className = "pdfSheet";
    view.tabIndex = 0;
    area.prepend(bar);
    area.append(view);
    let number = 1;
    let zoom = 100;
    let width = 0;

    function button(name: string, label: string, glyph: string, action: () => void) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = name;
      b.dataset.msgTitle = label;
      b.title = tr(label);
      if (glyph) icon(b, glyph);
      else b.setAttribute("aria-label", b.title);
      b.onclick = action;
      bar.append(b);
      return b;
    }
    const back = button("pdfPrevious", "上一页", "left", () => move(number - 1));
    const page = document.createElement("input");
    page.className = "pdfPage";
    page.inputMode = "numeric";
    page.autocomplete = "off";
    page.dataset.msgAriaLabel = "PDF 页码";
    page.ariaLabel = tr("PDF 页码");
    page.onfocus = () => page.select();
    page.onchange = () => move(Number(page.value));
    page.onkeydown = event => {
      if (localKey(event) && event.key === "Enter") {
        event.preventDefault();
        move(Number(page.value));
        view.focus();
      }
    };
    bar.append(page, " / " + doc.numPages);
    const next = button("pdfNext", "下一页", "right", () => move(number + 1));
    const out = button("pdfZoomOut", "缩小", "minus", () => resize(zoom - 25));
    const fit = button("pdfFit", "适应宽度", "", () => resize(100));
    const enlarge = button("pdfZoomIn", "放大", "plus", () => resize(zoom + 25));

    function move(n: number) {
      if (Number.isInteger(n) && n >= 1 && n <= doc.numPages && n !== number) {
        number = n;
        view.scrollTo(0, 0);
        void paint();
      }
      page.value = String(number);
      back.disabled = number === 1;
      next.disabled = number === doc.numPages;
    }
    function resize(percent: number) {
      zoom = percent;
      out.disabled = zoom <= 50;
      enlarge.disabled = zoom >= 400;
      fit.textContent = zoom + "%";
      const available = view.clientWidth;
      if (available && width !== Math.round(available * zoom / 100)) {
        width = Math.round(available * zoom / 100);
        void paint();
      }
    }
    async function paint() {
      const own = ++generation;
      task?.cancel();
      view.replaceChildren();
      try {
        const current = await doc.getPage(number);
        if (own !== generation) return;
        const base = current.getViewport({ scale: 1 });
        const layout = pdfLayout(base.width, base.height, width, devicePixelRatio);
        const viewport = current.getViewport({ scale: layout.scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        canvas.style.width = layout.width + "px";
        canvas.style.height = layout.height + "px";
        task = current.render({ canvas, viewport });
        try {
          await task.promise;
        } finally {
          current.cleanup();
        }
        if (own !== generation) return;
        notice.hidden = true;
        view.replaceChildren(canvas);
      } catch {
        if (own !== generation) return;
        notice.hidden = false;
        setMessage(notice, "无法预览 PDF，请下载查看");
      }
    }
    move(1);
    resize(100);
    observer = new ResizeObserver(() => resize(zoom));
    observer.observe(view);
  }
  void open().catch(error => {
    if (signal.aborted) return;
    close();
    if (error?.status === 401) login();
    setMessage(notice, error?.name === "PasswordException"
      ? "PDF 需要密码，请下载查看" : "无法预览 PDF，请下载查看");
  });
}
