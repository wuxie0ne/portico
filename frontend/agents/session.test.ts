import { test } from "node:test";
import assert from "node:assert/strict";
import {
  choiceLabel, configurationChange, currentLabel, sessionUsage, windowLabel, type SessionOption,
} from "./session.ts";

const model: SessionOption = {
  id: "provider-model", type: "select", category: "model", name: "Model", currentValue: "small",
  options: [{ value: "small", name: "Small" }, { value: "large", name: "Large" }],
};
const row = { state: "idle", revision: 42, turn: 3 };

test("send the offered id, value and original revision even if passive usage arrived", () => {
  assert.deepEqual(configurationChange(row, 41, model, "large"),
    { turn: 3, revision: 41, config_id: "provider-model", value: "large" });
  for (const bad of [0, 43, 1.5, NaN]) assert.equal(configurationChange(row, bad, model, "large"), undefined);
  for (const bad of ["small", "unknown"]) assert.equal(configurationChange(row, 42, model, bad), undefined);
  for (const changed of [{ state: "configuring" }, { state: "running" }, { from: "lead" },
    { delegated_to: "peer" }, { grant_to: "peer" }]) {
    assert.equal(configurationChange({ ...row, ...changed }, 42, model, "large"), undefined);
  }
  assert.equal(configurationChange(row, 42, { ...model, category: "mode" }, "large"), undefined);
  assert.equal(configurationChange(row, 42, { ...model, permission: true }, "large"), undefined);
});

test("compact display labels do not invent a provider, model, or thought level", () => {
  assert.equal(currentLabel(model), "Small");
  assert.equal(choiceLabel("model", "6.3 Astra", "gpt-6.3-astra"), "GPT-6.3 Astra");
  assert.equal(choiceLabel("model", "6.3 Astra", "other/6.3"), "6.3 Astra");
  assert.equal(choiceLabel("thought_level", "Thinking: high", "high"), "high");
  assert.equal(choiceLabel("thought_level", "Thinking: ", "high"), "Thinking: ");
});

test("account windows are independent from context occupancy and each other", () => {
  const usage = { used: 123840, size: 258400 };
  assert.deepEqual(sessionUsage({ usage, quota: [
    { window: "P7D", usedPercent: 36 }, { window: "PT5H", usedPercent: 100 },
  ] }), { context: { ...usage, left: 52 }, weekly: 64, hours: 0 });
  assert.equal(windowLabel(usage.size), "258K");
  assert.equal(windowLabel(1048576), "1.05M");
  assert.equal(sessionUsage({ usage: { used: 0, size: 1024 } }).context?.left, 100);
  assert.equal(sessionUsage({ usage: { used: 1200, size: 1024 } }).context?.left, 0);
  assert.deepEqual(sessionUsage({ usage: { used: 0, size: 0 }, quota: [{ window: "P7D", usedPercent: -1 }] }),
    { context: undefined, weekly: undefined, hours: undefined });
});
