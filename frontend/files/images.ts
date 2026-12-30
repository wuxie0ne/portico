type Preview = { size: number; image: string | null; text: string | null; truncated: boolean };

export async function imageBlob(host: string, path: string, data: Preview, signal: AbortSignal) {
  const invalid = (status: number) => Object.assign(Error(), { status });
  if (!data.image || !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(data.image))
    throw invalid(415);
  if (!Number.isSafeInteger(data.size) || data.size <= 0) throw invalid(409);
  if (data.size > 12 << 20) throw invalid(413);
  const res = await fetch("/api/" + encodeURIComponent(host) + "/files/download?" + new URLSearchParams({ path }), {
    signal, cache: "no-store", redirect: "error",
  });
  if (res.status !== 200 || Number(res.headers.get("Content-Length")) !== data.size) {
    await res.body?.cancel();
    throw res.ok ? invalid(409) : res;
  }
  const blob = await res.blob();
  // Preview and download are separate reads. A same-size replacement can
  // even have a different format. Match the host's raster signatures.
  const header = String.fromCharCode(...new Uint8Array(await blob.slice(0, 12).arrayBuffer()));
  const matches: Record<string, boolean> = {
    "image/png": header.startsWith("\x89PNG\r\n\x1a\n"),
    "image/jpeg": header.startsWith("\xff\xd8\xff"),
    "image/gif": /^GIF8[79]a/.test(header),
    "image/webp": header.startsWith("RIFF") && header.slice(8) === "WEBP",
  };
  signal.throwIfAborted();
  if (blob.size !== data.size || !matches[data.image]) throw invalid(409);
  return blob.slice(0, blob.size, data.image);
}

// Bound automatic reads per document. Keep SVG in image decoding mode and
// revoke the URL before exposing the decoded image to the user.
export function markdownImages(host: string, signal: AbortSignal, read: (path: string) => Promise<Preview>) {
  let remaining = 32 << 20;
  return async (path: string, image: HTMLImageElement) => {
    signal.throwIfAborted();
    const data = await read(path);
    signal.throwIfAborted();
    if (data.size > remaining) throw Error();
    remaining -= data.size;
    const blob = /\.svg$/i.test(path) && data.text && !data.truncated
      ? new Blob([data.text], { type: "image/svg+xml" })
      : await imageBlob(host, path, data, signal);
    signal.throwIfAborted();
    const url = URL.createObjectURL(blob);
    try {
      image.src = url;
      await image.decode();
      signal.throwIfAborted();
    } finally {
      URL.revokeObjectURL(url);
    }
  };
}
