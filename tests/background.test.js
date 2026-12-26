"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
require("../common.js");
require("../subscriber-service.js");
require("../cache.js");
const make = require("./builders.js");

test("a YouTube tab that hangs is given up on, and another one is asked", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const asked = [];
  let onMessage;
  const area = { get: async () => ({}), set: async () => {}, remove: async () => {} };
  const event = { addListener: () => {} };
  globalThis.browser = {
    storage: { local: area, session: area, onChanged: event },
    action: { onClicked: event },
    runtime: { onMessage: { addListener: (listener) => (onMessage = listener) } },
    tabs: {
      query: async () => [{ id: 1 }, { id: 2 }],
      sendMessage: (tab) => {
        asked.push(tab);
        if (tab === 1) return new Promise(() => {});
        return Promise.resolve({ status: 200, text: JSON.stringify(make.channelResponse(make.id(1), "7K subscribers")) });
      },
    },
  };
  require("../background.js");
  const result = onMessage({ type: "ysf:lookup", ref: { id: make.id(1) } }, { tab: { id: 1 } });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  assert.deepEqual(asked, [1]);
  t.mock.timers.tick(15_000);
  assert.equal((await result).count, 7000);
  assert.deepEqual(asked, [1, 2]);
});
