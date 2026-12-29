import { record } from "../workspace/target.ts";

export interface ReplyBatch {
  agent: "pi" | "codex" | "";
  session: string;
  replies: {id: string; text: string}[];
}

export function validBatch(value: unknown): value is ReplyBatch {
  return record(value) && (value.agent === "pi" || value.agent === "codex" || value.agent === "") &&
    typeof value.session === "string" && !!value.agent === !!value.session &&
    Array.isArray(value.replies) && value.replies.length <= (value.session ? 16 : 0) &&
    value.replies.every(row => record(row) && typeof row.id === "string" && row.id.length > 0 &&
      typeof row.text === "string" && row.text.length <= 262144 && !!row.text.trim());
}
