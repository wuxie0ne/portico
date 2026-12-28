// The gateway already supplies the file size. Refuse replacements that grow
// between listing and reading, including a streaming response with no length.
export const pdfLimit = 32 << 20;
export interface PDFSource {
  host: string;
  path: string;
  size: number;
}

export async function readPDF({ host, path, size }: PDFSource, signal: AbortSignal) {
  if (!Number.isSafeInteger(size) || size < 5 || size > pdfLimit) throw Error();
  const url = "/api/" + encodeURIComponent(host) + "/files/download?" + new URLSearchParams({ path });
  const response = await fetch(url, { signal, cache: "no-store", redirect: "error" });
  const length = response.headers.get("Content-Length");
  if (response.status !== 200 || !response.body || (length !== null && Number(length) !== size)) {
    await response.body?.cancel();
    throw response;
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (offset + value.length > size) {
      await reader.cancel();
      throw Error();
    }
    bytes.set(value, offset);
    offset += value.length;
  }
  if (offset !== size || !new TextDecoder().decode(bytes.subarray(0, 1024)).includes("%PDF-"))
    throw Error();
  return bytes;
}

// Zoom can enlarge the page on screen without allocating a matching bitmap.
// Both dimensions and total pixels matter for long reports on phone GPUs.
export function pdfLayout(pageWidth: number, pageHeight: number, width: number, density: number) {
  const height = width * pageHeight / pageWidth;
  if (!Number.isFinite(height) || height <= 0 || height > 1_000_000) throw Error();
  const ratio = Math.min(density, 4096 / width, 4096 / height, Math.sqrt(4_000_000 / (width * height)));
  return { width, height, scale: ratio * width / pageWidth };
}
