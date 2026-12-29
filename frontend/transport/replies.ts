import { record } from "../workspace/target.ts";

interface Reply {
  id: string;
  text: string;
}

export interface ReplyBatch {
  agent: "pi" | "codex" | "";
  session: string;
  replies: Reply[];
  version?: string;
  preview?: Reply;
}

function validReply(row: unknown): row is Reply {
  return record(row) && typeof row.id === "string" && row.id.length > 0 &&
    typeof row.text === "string" && row.text.length <= 262144 && !!row.text.trim();
}

export function validBatch(value: unknown): value is ReplyBatch {
  return record(value) && (value.agent === "pi" || value.agent === "codex" || value.agent === "") &&
    typeof value.session === "string" && !!value.agent === !!value.session &&
    (value.version === undefined || typeof value.version === "string" &&
      /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value.version)) &&
    (value.preview === undefined || !!value.session && validReply(value.preview)) &&
    Array.isArray(value.replies) && value.replies.length <= (value.session ? 16 : 0) &&
    value.replies.every(validReply);
}
