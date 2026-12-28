interface Endpoint {
  address: string;
  port: number;
  host: string;
  targetPort: number;
}
export interface Forward extends Endpoint {
  id: string;
  enabled: boolean;
  status: "off" | "listening" | "unavailable" | "conflict" | "waiting" | "unsupported" | "failed";
}
export interface Snapshot {
  revision: string;
  forwards: Forward[];
  addresses: { address: string; name: string }[];
}
export type Change = { action: "enable" | "disable" | "delete"; id: string } |
  ({ action: "save"; id?: string } & Endpoint);

// A mutation belongs to the snapshot the user edited. On a lost response
// the panel may fetch a new snapshot, but must never retry the mutation.
export async function requestPorts(signal: AbortSignal, previous?: Snapshot, change?: Change) {
  const options: RequestInit = {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    redirect: "manual",
  };
  if (change) {
    if (!previous) throw Error("Missing port revision");
    options.method = "POST";
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify({ ...change, revision: previous.revision });
  }
  const response = await fetch("/api/ports", options);
  if (response.status === 401) return { kind: "login" } as const;
  if (!response.ok)
    return { kind: "error", status: response.status, code: (await response.text()).trim() } as const;
  const snapshot: Snapshot = await response.json();
  if (!Array.isArray(snapshot.forwards) || !Array.isArray(snapshot.addresses) ||
      typeof snapshot.revision !== "string") throw Error("Invalid port snapshot");
  return { kind: "ok", snapshot } as const;
}
