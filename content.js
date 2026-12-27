"use strict";
/* Finds video cards, decides each one, and performs requests for the background script. */
(() => {
  const { YSF } = globalThis;
  const HOLD_MS = 2500; // longest time a card stays invisible while being looked up
  const RETRY_MS = 70_000; // the service itself refuses repeats for 60 s
  const MAX_RETRIES = 10;
  const SETTLE_MS = 1000; // time for the page's data to arrive before the player is read
  const root = document.documentElement;

  let settings = null; // null until storage has been read
  const entries = new Map(); // storage key -> entry; makes cached decisions synchronous
  const videoResults = new Map(); // videoId -> entry; memory only
  const cards = new WeakMap(); // card element -> { place, signature, parsed, since, answers, asked, retries }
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

  /**
   * YouTube keeps pages you visited in the document, so while the address is the
   * homepage's there can also be cards of a channel page, for example.
   */
  function isHomeCard(card) {
    const page = card.closest("ytd-browse");
    return !page || page.getAttribute("page-subtype") === "home";
  }

  /*
   * Where videos are filtered. `name` is what content.css looks for in
   * html[data-ysf-active], `setting` switches the place on or off, `path` is
   * tested against the address.
   */
  const HOMEPAGE = /^\/$/;
  const WATCH_PAGE = /^\/(watch$|live\/)/; // links to livestreams can use /live/<video ID>
  const PLAYER_PARTS = [
    {
      name: "endscreen",
      setting: "filterEndScreen",
      path: WATCH_PAGE,
      selector: ".ytp-fullscreen-grid .ytp-modern-videowall-still",
    },
    {
      name: "autoplay",
      setting: "stopAutoplay",
      path: WATCH_PAGE,
      selector: ".ytp-autonav-endscreen-countdown-overlay a.ytp-autonav-endscreen-link-container",
    },
  ];
  const SIDEBAR = {
    name: "sidebar",
    setting: "filterSidebar",
    path: WATCH_PAGE,
    selector: YSF.SIDEBAR_SELECTOR,
  };
  const PLACES = [
    { name: "home", setting: "filterHome", path: HOMEPAGE, selector: YSF.CARD_SELECTOR, owns: isHomeCard },
    SIDEBAR,
    ...PLAYER_PARTS,
  ];
  const CARDS = PLACES.filter((place) => !PLAYER_PARTS.includes(place));
  const ANY_CARD = CARDS.map((place) => place.selector).join();
  const ANY_PLAYER_LINK = PLAYER_PARTS.map((place) => place.selector).join();

  const isActive = (place) =>
    settings !== null &&
    place.path.test(location.pathname) &&
    settings[place.setting] &&
    YSF.isFiltering(settings);

  const cardsOf = (place) =>
    [...document.querySelectorAll(place.selector)].filter((card) => !place.owns || place.owns(card));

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
  function process(card, place, parsed = YSF.parseCard(card)) {
    const signature = parsed ? parsed.kind + parsed.videoId + parsed.refs.map(refKey) : "";
    let state = cards.get(card);
    // YouTube reuses elements for other videos, so compare content, not elements.
    if (state && state.signature === signature) return false;
    state = { place, signature, parsed, since: Date.now(), answers: new Map(), asked: new Set(), retries: 0 };
    cards.set(card, state);
    start(card, state);
    return true;
  }

  /** Decides a card again even if it is unchanged: the settings may not be. */
  function refresh(card, place, parsed) {
    if (!process(card, place, parsed)) start(card, cards.get(card));
  }

  function start(card, state) {
    const missing = apply(card, state).filter((ref) => !state.asked.has(refKey(ref)));
    if (!missing.length || !withinBudget(card, state, missing.length)) return;
    const update = () => {
      // Also runs on other pages: a card must never be left invisible.
      if (cards.get(card) !== state) return;
      apply(card, state);
      if (state.place.name === "autoplay") stopAutoplay();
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

  // Every hidden sidebar card brings the end of the list closer, and YouTube then
  // loads more. With a high minimum that would go on without anyone scrolling, so
  // the number of lookups is limited until someone does. Cards beyond it are shown,
  // which also stops YouTube from loading more.
  let unseen = 0;
  let unseenVideo = "";
  let deepest = 0; // scroll position; see onScroll
  const postponed = new Set(); // cards

  const currentVideo = () => location.pathname + new URLSearchParams(location.search).get("v");

  function withinBudget(card, state, lookups) {
    if (state.place !== SIDEBAR) return true;
    if (currentVideo() !== unseenVideo) {
      unseenVideo = currentVideo();
      deepest = 0;
      resumePostponed();
    }
    if (unseen >= settings.sidebarLookups) {
      state.since = 0; // no longer waiting for an answer
      setState(card, "show");
      postponed.add(card);
      return false;
    }
    unseen += lookups;
    return true;
  }

  function resumePostponed() {
    unseen = 0;
    const due = [...postponed];
    postponed.clear();
    for (const card of due) {
      const state = cards.get(card);
      if (!card.isConnected || !isActive(state.place)) continue;
      state.since = Date.now();
      start(card, state);
    }
  }

  // Only going further down counts. The browser also moves the page by itself when
  // hidden cards make it shorter, but never further down than someone has been.
  function onScroll() {
    if (window.scrollY <= deepest) return;
    deepest = window.scrollY;
    resumePostponed();
  }
  window.addEventListener("scroll", onScroll, { passive: true });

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
      const state = cards.get(card);
      if (!isActive(state.place)) {
        retryLater(card); // nothing to do for now; keep it in mind
        continue;
      }
      if (state.retries++ >= MAX_RETRIES) continue;
      for (const [key, answer] of state.answers) if (answer.retry) state.answers.delete(key);
      start(card, state);
    }
  }

  // --- The player ---------------------------------------------------------

  /*
   * The suggestions shown after a video and autoplay's next video are already in
   * the page while the video plays. They are read a moment after they change, when
   * the page's data has caught up, so that finding their channels rarely needs a request.
   */
  let playerTimer = 0;

  function readPlayerSoon() {
    playerTimer ||= setTimeout(readPlayer, SETTLE_MS);
  }

  function readPlayer() {
    clearTimeout(playerTimer);
    playerTimer = 0;
    const parts = PLAYER_PARTS.filter(isActive);
    const links = parts.flatMap((place) => cardsOf(place).map((link) => [link, place]));
    if (!links.length) return;
    const owners = YSF.watchPageOwners(document);
    for (const [link, place] of links) {
      refresh(link, place, YSF.parsePlayerLink(link, owners));
      if (place.name === "autoplay") watchCountdown(link.closest(COUNTDOWN));
    }
    stopAutoplay();
  }

  const COUNTDOWN = ".ytp-autonav-endscreen-countdown-overlay";
  const CANCEL = ".ytp-autonav-endscreen-upnext-cancel-button";
  const watched = new WeakSet();
  let cancelled = false; // whether the countdown now showing has been cancelled

  // Runs when the countdown appears and each time its number changes.
  const countdownObserver = new MutationObserver(stopAutoplay);

  function watchCountdown(countdown) {
    if (watched.has(countdown)) return;
    watched.add(countdown);
    countdownObserver.observe(countdown, {
      attributes: true,
      attributeFilter: ["style", "class"],
      childList: true,
      characterData: true,
      subtree: true,
    });
  }

  /** Cancels the countdown if the video it leads to is one that gets hidden. */
  function stopAutoplay() {
    const place = PLAYER_PARTS.find(({ name }) => name === "autoplay");
    // In a playlist the next video was chosen by whoever made or opened the list.
    if (!isActive(place) || new URLSearchParams(location.search).has("list")) return;
    for (const link of cardsOf(place)) {
      const countdown = link.closest(COUNTDOWN);
      if (!countdown.getClientRects().length) {
        cancelled = false;
        continue;
      }
      if (cancelled || link.getAttribute("data-ysf") !== "hide") continue;
      // The link may already lead elsewhere than when it was judged.
      const videoId = YSF.parsePlayerLink(link, new Map())?.videoId;
      if (videoId !== cards.get(link)?.parsed?.videoId) {
        readPlayerSoon();
        continue;
      }
      const button = countdown.querySelector(CANCEL);
      // Once per countdown: the click itself can change it and lead back here.
      cancelled = button !== null;
      button?.click();
    }
  }

  // --- Watching the page --------------------------------------------------

  /** @returns whether the active places changed */
  function markActive() {
    const active = PLACES.filter(isActive).map((place) => place.name).join(" ");
    if (active === (root.getAttribute("data-ysf-active") || "")) return false;
    if (active) root.setAttribute("data-ysf-active", active);
    else root.removeAttribute("data-ysf-active");
    return true;
  }

  function refreshAll() {
    for (const place of CARDS.filter(isActive)) {
      for (const card of cardsOf(place)) refresh(card, place);
    }
    readPlayerSoon();
  }

  function syncActive() {
    if (markActive()) refreshAll();
  }

  /** Settings or whitelist changed: decide every known card again. */
  function reapplyAll() {
    clearTimeout(resumeTimer);
    const wait = settings.pausedUntil - Date.now();
    if (settings.enabled && wait > 0) resumeTimer = setTimeout(syncActive, Math.min(wait + 50, 2 ** 31 - 1));
    markActive();
    refreshAll();
    readPlayer(); // now, or a countdown could still be judged by the old settings
  }

  /** New counts arrived, from a refresh or another tab: update the cards they belong to. */
  function applyFresh(updated) {
    for (const [videoId, entry] of videoResults) {
      if (updated.has(entry.id)) videoResults.set(videoId, updated.get(entry.id));
    }
    for (const card of PLACES.filter(isActive).flatMap(cardsOf)) {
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
      const owner = target.closest?.(ANY_CARD);
      if (owner) {
        touched.add(owner);
        continue;
      }
      if (target.closest?.(ANY_PLAYER_LINK)) {
        readPlayerSoon();
        continue;
      }
      for (const node of addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.matches(ANY_CARD)) touched.add(node);
        else node.querySelectorAll(ANY_CARD).forEach((card) => touched.add(card));
        if (node.matches(ANY_PLAYER_LINK) || node.querySelector(ANY_PLAYER_LINK)) readPlayerSoon();
      }
    }
    for (const card of touched) {
      const place = CARDS.find(({ selector }) => card.matches(selector));
      if (card.isConnected && place && isActive(place) && (!place.owns || place.owns(card))) process(card, place);
    }
  });
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["href", "page-subtype"],
  });

  // The video is over: read the player now rather than in a moment. Media events
  // don't bubble, hence the capturing listener.
  document.addEventListener("ended", readPlayer, true);

  // Single-page navigation; the observer above also notices path changes.
  for (const name of ["yt-navigate-start", "yt-navigate-finish", "yt-page-data-updated"]) {
    document.addEventListener(name, () => {
      syncActive();
      readPlayerSoon(); // its links may have changed before the page's data did
    });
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
    } else if (updated.size) {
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
