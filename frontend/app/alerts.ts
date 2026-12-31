import type { Layout } from "../workspace/layout.ts";
import { agentTarget, paneKey, samePane, type Target } from "../workspace/target.ts";
import { form } from "./auth.ts";
import { $, storedJSON } from "./dom.ts";
import { active, page } from "./workspace.ts";

type Kind = "blocked" | "error" | "done";
type State = Kind | "working";
type Signal = { state: State; started?: number };
const signals = new Map<string, Signal>();
const starts = new WeakMap<Element, number>();
const bindings = new WeakMap<Element, string>();
const storageKey = "porticoAlerts";
const priority: Kind[] = ["blocked", "error", "done"];
const prefs = { sound: false, visual: true, focused: true, volume: 45, voice: "Soft",
  blocked: true, error: true, done: true };
let audio: AudioContext | undefined;

export function soundEnabled() {
  return prefs.sound && prefs.volume > 0 && priority.some(k => prefs[k]);
}

function unlock() {
  if (!window.AudioContext) return;
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume().catch(() => {});
  } catch { /* Visual alerts remain available without audio output. */ }
}

function play(kind: Kind) {
  if (!audio || audio.state !== "running" || !prefs.volume) return;
  const notes = {
    blocked: [[0, 660, .13], [.14, 880, .16]],
    error: [[0, 415, .12], [.15, 311, .13]],
    done: [[0, 740, .22]],
  };
  const digital = prefs.voice === "Digital", glass = prefs.voice === "Glass";
  const partials = glass ? [[1, 1], [2.73, .16], [4.1, .04]]
    : digital ? [[1, .88], [3, .13], [5, .055]] : [[1, 1], [2, .07]];
  const start = audio.currentTime + .01;
  for (const [offset, hz, length] of notes[kind]) {
    for (const [ratio, weight] of partials) {
      const osc = audio.createOscillator(), gain = audio.createGain();
      const at = start + offset;
      osc.frequency.value = hz * ratio * (glass ? 1 : digital ? 1.1 : .8);
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(weight * .18 * prefs.volume / 100, at + (glass || digital ? .005 : .018));
      gain.gain.exponentialRampToValueAtTime(.00001, at + length);
      osc.connect(gain).connect(audio.destination);
      osc.start(at);
      osc.stop(at + length);
    }
  }
}

const pending = new Map<string, { target: Target; signal: Signal }>();
let timer: number | undefined;
function eligible(target: Target, state: State) {
  return state !== "working" && soundEnabled() && prefs[state] && form.hidden &&
    (prefs.focused || document.hidden || !document.hasFocus() || page !== "panes" || !samePane(active?.target, target));
}
function queue(target: Target, signal: Signal) {
  if (!eligible(target, signal.state) || audio?.state !== "running") return false;
  pending.set(paneKey(target), { target, signal });
  timer ??= window.setTimeout(flush, document.hidden ? 900 : 650);
  return true;
}

function flush() {
  timer = undefined;
  const batch = [...pending.values()];
  pending.clear();
  function emit() {
    const kind = priority.find(k => batch.some(({target, signal}) =>
      signal.state === k && signal === signals.get(paneKey(target)) &&
      signal.started !== undefined && performance.now() - signal.started < 3000 && eligible(target, k)));
    if (!kind || audio?.state !== "running") return;
    // Only store the time. A suspended background page must never hold the lock.
    const now = Date.now();
    const age = now - Number(localStorage.porticoLastCue);
    if (age >= 0 && age < 850) return;
    localStorage.porticoLastCue = String(now);
    play(kind);
  }
  // One short burst across same-origin pages. Never queue a delayed replay.
  if (!navigator.locks) return emit();
  void navigator.locks.request("portico-alert", { ifAvailable: true }, lock => {
    if (lock) emit();
  }).catch(() => {});
}

export function updateSignal(target: Target, state: string, fresh = false) {
  const key = paneKey(target);
  const old = signals.get(key);
  if (!fresh && old?.state === state) return false;
  if (state === "working" || state === "blocked" || state === "error" || (state === "done" && fresh)) {
    const signal: Signal = { state, started: fresh ? performance.now() : undefined };
    signals.set(key, signal);
    return fresh && queue(target, signal);
  }
  signals.delete(key);
  return false;
}

type Agent = { id: string; turn?: number; state?: string; permissions?: number };
export function agentSignals(host: string, online: boolean, previous: Map<string, Agent>, rows: Agent[]) {
  for (const a of rows) {
    const old = previous.get(a.id);
    const live = online && !!old;
    const state = a.permissions ? "blocked" : a.state === "failed" ? "error"
      : a.state === "running" ? "working" : a.state === "idle" && a.turn > 0 ? "done" : "";
    const fresh = live && (state === "blocked" ? a.permissions > old.permissions || old.turn !== a.turn
      : state === "error" ? old.state !== "failed"
      : state === "done" && (old.turn < a.turn || old.state === "running" || old.state === "waiting"));
    updateSignal(agentTarget(host, a.id), state, fresh);
  }
  const live = new Set(rows.map(a => a.id));
  for (const id of previous.keys()) if (!live.has(id)) updateSignal(agentTarget(host, id), "");
}

export function resetSignals() {
  signals.clear();
  pending.clear();
  clearTimeout(timer);
  timer = undefined;
  refresh();
}

export function acknowledge(target?: Target) {
  if (!target) return;
  const key = paneKey(target), signal = signals.get(key);
  if (!signal || signal.started === undefined) return;
  if (signal.state === "done") signals.delete(key);
  else signal.started = undefined;
  refresh(key);
}

function refresh(key?: string) {
  for (const el of document.querySelectorAll<HTMLElement>(".signalSlot")) {
    const id = bindings.get(el);
    if (!key || key === id) paint(el, id);
  }
}

function paint(el: HTMLElement, key?: string) {
  const signal = prefs.visual && key ? signals.get(key) : undefined;
  const state = signal?.state || "";
  if (el.dataset.signal !== state) el.dataset.signal = state;
  const since = signal?.started;
  const age = since === undefined ? Infinity : performance.now() - since;
  if (age >= 15000) {
    el.classList.remove("pulsing");
    starts.delete(el);
  } else if (starts.get(el) !== since) {
    starts.set(el, since);
    el.style.setProperty("--delay", -age + "ms");
    // Restart only for a new incident, never for a progress repaint.
    if (el.classList.contains("pulsing")) {
      for (const animation of el.getAnimations())
        if (animation instanceof CSSAnimation && animation.animationName === "signalPulse")
          animation.currentTime = 0;
    } else el.classList.add("pulsing");
  }
}

export function bindSignal(el: HTMLElement, target?: Target) {
  const key = target && paneKey(target);
  el.classList.add("signalSlot");
  if (key) bindings.set(el, key);
  else bindings.delete(el);
  paint(el, key);
}

// Preserve the split topology, ignoring user ratios so even narrow leaves stay legible.
export function tabSignals(button: HTMLElement, layout: Layout) {
  let slot = button.querySelector<HTMLElement>(".tabMap");
  if (!slot) {
    slot = document.createElement("span");
    slot.className = "tabMap";
    slot.ariaHidden = "true";
    button.append(slot);
  }
  function draw(el: HTMLElement, node: Layout) {
    if (!("direction" in node)) {
      if (el.childElementCount) el.replaceChildren();
      delete el.dataset.axis;
      bindSignal(el, node.target);
      return;
    }
    if (el.classList.contains("signalSlot")) {
      bindSignal(el);
      el.classList.remove("signalSlot");
      delete el.dataset.signal;
    }
    if (el.dataset.axis !== node.direction) el.dataset.axis = node.direction;
    if (!el.childElementCount) el.append(document.createElement("span"), document.createElement("span"));
    node.children.forEach((child, i) => draw(el.children[i] as HTMLElement, child));
  }
  draw(slot, layout);
}

export function initAlerts() {
  function load() {
    const saved = storedJSON(localStorage[storageKey]) || {};
    for (const [key, value] of Object.entries(prefs)) {
      const input = $("#alert-" + key) as HTMLInputElement;
      const next = saved[key];
      if (typeof value === "boolean") input.checked = typeof next === "boolean" ? next : key !== "sound";
      else if (key === "volume") input.value = String(Number.isFinite(next) ? next : 45);
      else input.value = ["Soft", "Glass", "Digital"].includes(next) ? next : "Soft";
      input.oninput = () => sync(true);
    }
    sync(false);
  }
  function sync(save: boolean) {
    for (const key of Object.keys(prefs)) {
      const el = $("#alert-" + key) as HTMLInputElement;
      prefs[key] = el.type === "checkbox" ? el.checked : el.type === "range" ? el.valueAsNumber : el.value;
    }
    if (save) {
      localStorage[storageKey] = JSON.stringify(prefs);
      if (soundEnabled()) unlock();
    }
    $("#alertVolume").textContent = prefs.volume + "%";
    refresh();
  }
  load();
  for (const kind of priority) $("#listen-" + kind).onclick = () => {
    unlock();
    if (audio?.state === "running") play(kind);
    else if (audio) {
      const start = performance.now();
      void audio.resume().then(() => { if (performance.now() - start < 1000) play(kind); }).catch(() => {});
    }
  };
  for (const type of ["pointerdown", "keydown", "touchend"]) document.addEventListener(type, event => {
    if (event.isTrusted && soundEnabled() && audio?.state !== "running") unlock();
  }, true);
  window.addEventListener("storage", e => { if (e.key === storageKey) load(); });
}
