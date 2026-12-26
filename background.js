"use strict";
/*
 * Owns the lookup queue so that limits, de-duplication and cache writes apply
 * across all YouTube tabs. Requests are carried out by a YouTube tab
 * (see "ysf:fetch" in content.js), so they are same-origin and cookie-free.
 */
(() => {
  const { YSF } = globalThis;
  let settings = YSF.DEFAULTS;
  const getSettings = () => settings;

  const cache = new YSF.ChannelCache({ storage: browser.storage.local, getSettings });
  // Firefox unloads this script when idle, so the pause has to be stored.
  const session = browser.storage.session;
  const onPause = (blockedUntil) => void session.set({ blockedUntil }).catch(console.warn);
  const service = new YSF.SubscriberService({ transport, cache, getSettings, onPause });

  // Every message waits for this, so no single failure may reject it.
  const ready = Promise.allSettled([
    browser.storage.local.get(YSF.SETTINGS_KEY).then(async (stored) => {
      settings = YSF.normalizeSettings(stored[YSF.SETTINGS_KEY]);
      await cache.prune();
    }),
    session.get("blockedUntil").then((stored) => {
      service.blockedUntil = stored.blockedUntil || 0;
    }),
  ]);
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[YSF.SETTINGS_KEY]) {
      settings = YSF.normalizeSettings(changes[YSF.SETTINGS_KEY].newValue);
    }
  });

  const TAB_TIMEOUT_MS = 15_000; // the tab itself gives up on a request after 10 s

  function askTab(id, request) {
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(resolve, TAB_TIMEOUT_MS, "timeout");
    });
    const answer = browser.tabs.sendMessage(id, { type: "ysf:fetch", request }, { frameId: 0 });
    return Promise.race([answer, timeout]).finally(() => clearTimeout(timer));
  }

  async function transport(request, tabId) {
    const others = await browser.tabs.query({ url: "https://www.youtube.com/*" });
    const ids = new Set([tabId, ...others.filter((t) => !t.discarded).map((t) => t.id)]);
    ids.delete(undefined);
    let timedOut = false;
    for (const id of ids) {
      let response;
      try {
        response = await askTab(id, request);
      } catch {
        continue; // tab closed or has no content script; try another
      }
      if (response === "timeout") {
        timedOut = true;
        continue;
      }
      if (response?.error) throw new Error(response.error);
      if (response) return response;
    }
    throw new Error(timedOut ? "timeout" : "no-youtube-tab");
  }

  const validRef = (ref) =>
    (ref?.id && YSF.CHANNEL_ID_RE.test(ref.id)) ||
    (ref?.videoId && YSF.VIDEO_ID_RE.test(ref.videoId)) ||
    (typeof ref?.path === "string" && YSF.parseChannelUrl(ref.path)?.path === ref.path);

  const handlers = {
    "ysf:lookup": ({ ref }, sender) =>
      validRef(ref)
        ? service.lookup(ref, sender.tab?.id)
        : { count: null, error: "invalid reference" },
    "ysf:refresh": async ({ id }) => {
      if (!YSF.CHANNEL_ID_RE.test(id)) return { error: "invalid reference" };
      try {
        return await service.channel(id, { force: true });
      } catch (error) {
        return { error: error.message }; // the previous entry stays in the cache
      }
    },
    "ysf:clear-cache": () => cache.clear(),
  };

  browser.runtime.onMessage.addListener((message, sender) => {
    const handler = handlers[message?.type];
    return handler ? ready.then(() => handler(message, sender)) : undefined;
  });

  browser.action.onClicked.addListener(() => browser.runtime.openOptionsPage());
})();
