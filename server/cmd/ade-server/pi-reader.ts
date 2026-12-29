// Loaded only by "ade-server read-with pi". No tools, commands or prompts.
import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

async function publish(session: string, id?: string, text?: string) {
  const path = process.env.PORTICO_REPLIES_SOCKET;
  if (!path) return;
  await new Promise<void>((resolve) => {
    const socket = createConnection(path);
    socket.setTimeout(1000);
    socket.on("connect", () => socket.write(JSON.stringify({ agent: "pi", session, id, text }) + "\n"));
    socket.on("data", () => socket.destroy());
    socket.on("error", () => socket.destroy());
    socket.on("timeout", () => socket.destroy());
    socket.on("close", () => resolve());
  });
}

export default function (pi: ExtensionAPI) {
  let session = "";
  let beforeRun: string | null = null;
  async function changeSession(_event: unknown, ctx: ExtensionContext) {
    // /tree changes the active branch without changing Pi's session id.
    session = ctx.sessionManager.getSessionId() + ":" + randomUUID();
    await publish(session);
  }
  pi.on("session_start", changeSession);
  pi.on("session_tree", changeSession);
  pi.on("agent_start", (_event, ctx) => {
    beforeRun = ctx.sessionManager.getLeafId();
  });
  pi.on("agent_settled", async (event, ctx) => {
    if (event.aborted || !session) return;
    // Skip bookkeeping records, never replay old turns when a run fails.
    const manager = ctx.sessionManager;
    let entry = manager.getLeafEntry();
    while (entry && entry.id !== beforeRun && entry.type !== "message") {
      entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined;
    }
    if (entry?.type !== "message" || entry.id === beforeRun ||
        entry.message.role !== "assistant" || entry.message.stopReason !== "stop") return;
    const text = entry.message.content.filter(block => block.type === "text").map(block => block.text).join("\n");
    if (text.trim() && Buffer.byteLength(text) <= 256 * 1024) await publish(session, entry.id, text);
  });
}
