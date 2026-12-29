export interface Row {
  thread_id: string;
  project: { name: string };
  thread_name: string;
  subject: string;
  last_at: string;
  message_count: number;
}
export interface Snapshot {
  id: string;
  name: string;
  kind: string;
  sent_sha256: string;
}
export interface Thread extends Row {
  revision: string;
  target: string;
  messages: {
    id: string;
    created_at: string;
    author: { name: string; host: string; kind: string };
    body: string;
    own_words: string;
    attachments: Snapshot[] | null;
  }[];
}

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const res = await fetch("/api/plannotator/" + path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
    cache: "no-store",
  });
  if (!res.ok) throw Error();
  return res.json();
}

export const threads = (signal: AbortSignal) => read<Row[]>("threads", signal);
export const thread = (id: string, signal: AbortSignal) =>
  read<Thread>("threads/" + encodeURIComponent(id), signal);
export async function snapshot(file: Snapshot, signal: AbortSignal) {
  const data = await read<{ text: string; hash: string }>(
    "attachments/" + encodeURIComponent(file.id), signal,
  );
  if (data.hash !== file.sent_sha256) throw Error();
  return data.text;
}

// A disconnected POST may already have reached the harness. Never reconnect it.
export async function reply(t: Thread, words: string, signal: AbortSignal) {
  const res = await fetch("/api/plannotator/threads/" + encodeURIComponent(t.thread_id) + "/reply", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(35000)]),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revision: t.revision, words, key: crypto.randomUUID() }),
  });
  if (res.status === 409) return "stale";
  if (!res.ok || !(await res.json()).sent) throw Error();
  return "sent";
}
