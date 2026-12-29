// Loaded only by "ade-server read-with pi". No tools, commands or prompts.
import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

async function publish(session: string, id?: string, text?: string, preview = false) {
  const path = process.env.PORTICO_REPLIES_SOCKET;
  if (!path) return false;
  const key = preview ? { previewID: id } : { id };
  const payload = JSON.stringify({ agent: "pi", session, ...key, text });
  if (Buffer.byteLength(payload) > 512 * 1024) return false;
  return new Promise<boolean>((resolve) => {
    const socket = createConnection(path);
    let accepted = false;
    socket.setTimeout(1000);
    socket.on("connect", () => socket.write(payload + "\n"));
    socket.on("data", () => {
      accepted = true;
      socket.destroy();
    });
    socket.on("error", () => socket.destroy());
    socket.on("timeout", () => socket.destroy());
    socket.on("close", () => resolve(accepted));
  });
}

export default function (pi: ExtensionAPI) {
  let session = "";
  let beforeRun: string | null = null;
  let preview = "";
  let pending: (() => string) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sending: Promise<boolean> | undefined;
  let streaming = false;

  // Keep at most one socket and one pending snapshot. Only extract assistant
  // text when flushing, never thinking, tool arguments or tool results.
  function flush() {
    timer = undefined;
    if (!pending) return;
    const text = pending();
    pending = undefined;
    if (!text.trim()) return;
    if (Buffer.byteLength(text) > 256 * 1024) {
      streaming = false;
      if (preview) sending = publish(session, preview, "", true);
      preview = "";
      return;
    }
    preview ||= randomUUID();
    sending = publish(session, preview, text, true);
    const current = preview;
    timer = setTimeout(async () => {
      await sending;
      if (preview === current) flush();
    }, 150);
  }

  async function finish(id?: string, text?: string) {
    clearTimeout(timer);
    timer = undefined;
    pending = undefined;
    streaming = false;
    const previous = preview;
    preview = "";
    await sending;
    if (id && text?.trim() && Buffer.byteLength(text) <= 256 * 1024) {
      if (await publish(session, id, text)) return;
    }
    if (previous) await publish(session, previous, "", true);
  }

  async function changeSession(_event: unknown, ctx: ExtensionContext) {
    await finish();
    // /tree changes the active branch without changing Pi's session id.
    session = ctx.sessionManager.getSessionId() + ":" + randomUUID();
    await publish(session);
  }
  pi.on("session_start", changeSession);
  pi.on("session_tree", changeSession);
  pi.on("session_shutdown", async () => {
    await finish();
    session = "";
  });
  pi.on("agent_start", (_event, ctx) => {
    beforeRun = ctx.sessionManager.getLeafId();
  });
  pi.on("message_start", async ({ message }) => {
    if (message.role !== "assistant") return;
    await finish();
    streaming = true;
  });
  pi.on("message_update", ({ message, assistantMessageEvent }) => {
    if (!session || !streaming || message.role !== "assistant" || assistantMessageEvent.type !== "text_delta") return;
    pending = () => message.content.filter(block => block.type === "text").map(block => block.text).join("\n");
    if (!timer) flush();
  });
  pi.on("message_end", ({ message }) => {
    if (message.role === "assistant" && message.stopReason !== "stop") return finish();
  });
  pi.on("agent_settled", async (event, ctx) => {
    if (event.aborted || !session) return finish();
    // Skip bookkeeping records, never replay old turns when a run fails.
    const manager = ctx.sessionManager;
    let entry = manager.getLeafEntry();
    while (entry && entry.id !== beforeRun && entry.type !== "message") {
      entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined;
    }
    if (entry?.type !== "message" || entry.id === beforeRun ||
        entry.message.role !== "assistant" || entry.message.stopReason !== "stop") return finish();
    const text = entry.message.content.filter(block => block.type === "text").map(block => block.text).join("\n");
    await finish(entry.id, text);
  });
}
