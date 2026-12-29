import { configureReading } from "./reading.ts";
import { configureNativeInbox, stopInbox } from "./inbox.ts";
import { $, element, icon } from "./dom.ts";
import { openInspector, syncFiles } from "./files.ts";
import { setMessage } from "./i18n.ts";

interface Inbox {
  name: string;
  origin: string;
  embed: boolean;
}

export let inboxExpanded = false;

export function toggleInboxSize() {
  inboxExpanded = !inboxExpanded;
  $("#plannotatorExpand").setAttribute("aria-pressed", String(inboxExpanded));
  syncFiles();
}

// A single live frame belongs to this browser page. Never derive its URL
// from the focused terminal, a restored layout or a message from the frame.
export function initPlannotator() {
  $("#plannotatorOpen").onclick = () => openInspector("plannotator");
  $("#plannotatorExpand").onclick = toggleInboxSize;
}

export function releaseInbox(clear = true) {
  stopInbox(clear);
  $("#plannotatorPane > iframe")?.remove();
  $("#plannotatorBar").hidden = true;
  $("#plannotatorIdentity").textContent = $("#plannotatorOrigin").textContent = "";
  for (const button of ["#plannotatorBack", "#plannotatorExternal", "#plannotatorReload"])
    $(button).onclick = null;
  $("#plannotatorList").hidden = false;
  inboxExpanded = false;
  $("#plannotatorExpand").setAttribute("aria-pressed", "false");
}

export function configureInboxes(entries: Inbox[] = [], native = false) {
  const list = $("#plannotatorList");
  $("#plannotatorOpen").hidden = $("#plannotatorTab").hidden = false;
  configureReading(Boolean(entries.length || native));
  configureNativeInbox(native);
  list.replaceChildren();
  for (const entry of entries) {
    const row = element("div", "", list);
    element("bdi", entry.name, row);
    element("small", entry.origin, row);
    const external = () => window.open(entry.origin, "_blank", "noopener,noreferrer");
    if (entry.embed) {
      const open = element("button", "", row);
      setMessage(open, "在面板中打开");
      open.className = "primary";
      open.onclick = () => {
        if (!row.isConnected || list.hidden) return;
        const frame = document.createElement("iframe");
        frame.title = "Plannotator · " + entry.name;
        frame.referrerPolicy = "no-referrer";
        frame.sandbox.add("allow-scripts", "allow-same-origin", "allow-forms",
          "allow-downloads", "allow-popups", "allow-popups-to-escape-sandbox");
        frame.src = entry.origin;
        list.hidden = true;
        $("#plannotatorBar").hidden = false;
        $("#plannotatorIdentity").textContent = entry.name;
        $("#plannotatorOrigin").textContent = entry.origin;
        $("#plannotatorExternal").onclick = external;
        $("#plannotatorReload").onclick = () => { frame.src = entry.origin; };
        $("#plannotatorBack").onclick = () => {
          releaseInbox();
          syncFiles();
          open.focus();
        };
        $("#plannotatorPane").append(frame);
        $("#plannotatorBack").focus();
      };
    }
    const link = element("button", "", row);
    setMessage(link, "在新标签页打开");
    icon(link, "external");
    link.onclick = external;
  }
}
