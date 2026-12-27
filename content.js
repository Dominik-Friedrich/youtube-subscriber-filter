"use strict";
/* Finds homepage cards, decides each one, and performs requests for the background script. */
(() => {
  const { YSF } = globalThis;
  const HOLD_MS = 2500; // longest time a card stays invisible while being looked up
  const RETRY_MS = 70_000; // the service itself refuses repeats for 60 s
  const MAX_RETRIES = 10;
  const root = document.documentElement;

  let settings = null; // null until storage has been read
  const entries = new Map(); // storage key -> entry; makes cached decisions synchronous
  const videoResults = new Map(); // videoId -> entry; memory only
  const cards = new WeakMap(); // card element -> { signature, parsed, since, answers, asked, retries }
  let resumeTimer = 0;

  // --- Requests on behalf of the background script ------------------------

  const ALLOWED = /^\/(youtubei\/v1\/(browse|navigation\/resolve_url)|oembed)\?/;

  async function doFetch({ path, body }) {
    if (!ALLOWED.test(path)) return { error: "blocked request" };
    // content.fetch is the page's own fetch, making this a same-origin request.
    const pageFetch = typeof content !== "undefined" && content.fetch ? content.fetch.bind(content) : fetch;
    const options = { credentials: "omit", signal: AbortSignal.timeout(10_000) };
    if (body) {
      options.method = "POST";
      options.headers = { "Content-Type": "application/json" };
      options.body = body;
    }
    try {
      const response = await pageFetch("https://www.youtube.com" + path, options);
      return { status: response.status, text: await response.text() };
    } catch (error) {
      return { error: "network: " + (error?.message || error) };
    }
  }

  browser.runtime.onMessage.addListener((message) =>
    message?.type === "ysf:fetch" ? doFetch(message.request) : undefined,
  );

  // --- Deciding -----------------------------------------------------------

  const isHome = () => location.pathname === "/";
  const isActive = () => settings !== null && isHome() && YSF.isFiltering(settings);

  const refKey = (ref) => ref.id || ref.path || ref.videoId;

  function fresh(key) {
    const entry = entries.get(key);
    return YSF.isFresh(entry, settings) ? entry : undefined;
  }

  function known(ref) {
    if (ref.videoId) return videoResults.get(ref.videoId);
    const id = ref.id || fresh(YSF.ALIAS_PREFIX + ref.path)?.id;
    return id && fresh(YSF.CHANNEL_PREFIX + id);
  }

  function isAllowed(ref, answer) {
    const id = ref.id || answer?.id || entries.get(YSF.ALIAS_PREFIX + ref.path)?.id;
    return id !== undefined && entries.has(YSF.ALLOW_PREFIX + id);
  }

  /**
   * YouTube keeps pages you visited in the document, so while the address is the
   * homepage's there can also be cards of a channel page, for example.
   */
  function isHomeCard(card) {
    const page = card.closest("ytd-browse");
    return !page || page.getAttribute("page-subtype") === "home";
  }

  const homeCards = () => [...document.querySelectorAll(YSF.CARD_SELECTOR)].filter(isHomeCard);

  function setState(card, value) {
    if (value === "show") card.removeAttribute("data-ysf");
    else if (card.getAttribute("data-ysf") !== value) card.setAttribute("data-ysf", value);
  }

  function apply(card, state) {
    const { parsed } = state;
    if (!parsed || (parsed.kind === "short" && !settings.includeShorts)) {
      setState(card, "show");
      return [];
    }
    // Each answer is remembered per card, so an entry expiring in an open tab
    // doesn't change what is already on screen.
    const missing = [];
    const results = parsed.refs.map((ref) => {
      const entry = known(ref) || state.answers.get(refKey(ref));
      if (isAllowed(ref, entry)) return { allowed: true }; // no lookup needed
      if (entry) state.answers.set(refKey(ref), entry);
      else missing.push(ref);
      return entry;
    });
    const decision = YSF.decide(results, settings);
    const waitedLong = Date.now() - state.since >= HOLD_MS;
    setState(card, decision === "pending" && waitedLong ? "show" : decision);
    return decision === "pending" ? missing : [];
  }

  /** @returns whether the card was new and is being handled */
  function process(card) {
    const parsed = YSF.parseCard(card);
    const signature = parsed ? parsed.kind + parsed.videoId + parsed.refs.map(refKey) : "";
    let state = cards.get(card);
    // YouTube reuses elements for other videos, so compare content, not elements.
    if (state && state.signature === signature) return false;
    state = { signature, parsed, since: Date.now(), answers: new Map(), asked: new Set(), retries: 0 };
    cards.set(card, state);
    start(card, state);
    return true;
  }

  function start(card, state) {
    const missing = apply(card, state).filter((ref) => !state.asked.has(refKey(ref)));
    if (!missing.length) return;
    const update = () => {
      // Also runs away from the homepage: a card must never be left invisible.
      if (cards.get(card) === state) apply(card, state);
    };
    setTimeout(update, HOLD_MS + 10);
    for (const ref of missing) {
      state.asked.add(refKey(ref));
      browser.runtime
        .sendMessage({ type: "ysf:lookup", ref })
        .catch((error) => ({ count: null, error: String(error), retry: true }))
        .then((entry) => {
          entry ||= { count: null, error: "no answer", retry: true };
          state.asked.delete(refKey(ref));
          state.answers.set(refKey(ref), entry);
          if (ref.videoId && !entry.error) videoResults.set(ref.videoId, entry);
          update();
          if (entry.retry) retryLater(card);
        });
    }
  }

  // Cards whose lookup failed are shown, and looked up again a little later.
  const retrying = new Set();
  let retryTimer = 0;

  function retryLater(card) {
    retrying.add(card);
    retryTimer ||= setTimeout(retryFailed, RETRY_MS);
  }

  function retryFailed() {
    retryTimer = 0;
    const due = [...retrying].filter((card) => card.isConnected && cards.has(card));
    retrying.clear();
    for (const card of due) {
      if (!isActive()) {
        retryLater(card); // nothing to do for now; keep it in mind
        continue;
      }
      const state = cards.get(card);
      if (state.retries++ >= MAX_RETRIES) continue;
      for (const [key, answer] of state.answers) if (answer.retry) state.answers.delete(key);
      start(card, state);
    }
  }

  // --- Watching the page --------------------------------------------------

  /** Decides every card again, also unchanged ones: the settings may not be. */
  function refreshAll() {
    for (const card of homeCards()) {
      if (!process(card)) start(card, cards.get(card));
    }
  }

  function syncActive() {
    const active = isActive();
    if (active === root.hasAttribute("data-ysf-active")) return;
    root.toggleAttribute("data-ysf-active", active);
    if (active) refreshAll();
  }

  /** Settings or whitelist changed: decide every known card again. */
  function reapplyAll() {
    clearTimeout(resumeTimer);
    const wait = settings.pausedUntil - Date.now();
    if (settings.enabled && wait > 0) resumeTimer = setTimeout(syncActive, Math.min(wait + 50, 2 ** 31 - 1));
    const active = isActive();
    root.toggleAttribute("data-ysf-active", active);
    if (active) refreshAll();
  }

  /** New counts arrived, from a refresh or another tab: update the cards they belong to. */
  function applyFresh(updated) {
    for (const [videoId, entry] of videoResults) {
      if (updated.has(entry.id)) videoResults.set(videoId, updated.get(entry.id));
    }
    for (const card of homeCards()) {
      const state = cards.get(card);
      if (!state?.parsed) continue;
      let affected = state.parsed.refs.some((ref) => updated.has(ref.id));
      for (const [key, answer] of state.answers) {
        if (!updated.has(answer.id)) continue;
        state.answers.set(key, updated.get(answer.id));
        affected = true;
      }
      if (affected) apply(card, state);
    }
  }

  // Mutation callbacks run before the next paint, so cached channels are hidden
  // without ever being drawn.
  const observer = new MutationObserver((mutations) => {
    syncActive();
    if (!root.hasAttribute("data-ysf-active")) return;
    const touched = new Set();
    for (const { target, addedNodes, attributeName } of mutations) {
      if (attributeName === "page-subtype") {
        // The page became the homepage after its cards were added.
        target.querySelectorAll(YSF.CARD_SELECTOR).forEach((card) => touched.add(card));
        continue;
      }
      const owner = target.closest?.(YSF.CARD_SELECTOR);
      if (owner) {
        touched.add(owner);
        continue;
      }
      for (const node of addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.matches(YSF.CARD_SELECTOR)) touched.add(node);
        else node.querySelectorAll(YSF.CARD_SELECTOR).forEach((card) => touched.add(card));
      }
    }
    for (const card of touched) if (card.isConnected && isHomeCard(card)) process(card);
  });
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["href", "page-subtype"],
  });

  // Single-page navigation; the observer above also notices path changes.
  for (const name of ["yt-navigate-start", "yt-navigate-finish", "yt-page-data-updated"]) {
    document.addEventListener(name, syncActive);
  }
  window.addEventListener("popstate", syncActive);
  window.addEventListener("pageshow", syncActive);

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || settings === null) return;
    const updated = new Map();
    for (const [key, { newValue }] of Object.entries(changes)) {
      if (key === YSF.SETTINGS_KEY) continue;
      if (newValue && key.startsWith(YSF.CHANNEL_PREFIX)) updated.set(newValue.id, newValue);
      if (newValue) entries.set(key, newValue);
      else entries.delete(key);
    }
    if (changes[YSF.SETTINGS_KEY]) {
      settings = YSF.normalizeSettings(changes[YSF.SETTINGS_KEY].newValue);
    }
    if (Object.keys(changes).some((k) => k === YSF.SETTINGS_KEY || k.startsWith(YSF.ALLOW_PREFIX))) {
      reapplyAll();
    } else if (updated.size && isActive()) {
      applyFresh(updated);
    }
  });

  browser.storage.local.get(null).then((stored) => {
    settings = YSF.normalizeSettings(stored[YSF.SETTINGS_KEY]);
    delete stored[YSF.SETTINGS_KEY];
    for (const [key, entry] of Object.entries(stored)) entries.set(key, entry);
    reapplyAll();
  });
})();
