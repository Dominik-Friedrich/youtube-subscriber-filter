"use strict";
/*
 * Everything that knows what YouTube's responses look like, plus the lookup
 * queue. If counts stop working after a YouTube change, this is the file to fix.
 *
 * Why not the /about HTML page: a credentials:"omit" request for it can fail,
 * apparently because YouTube redirects EU visitors without cookies to its
 * consent page.
 * The JSON endpoint used by the site itself needs neither cookies nor a key.
 */
(() => {
  const YSF = (globalThis.YSF = globalThis.YSF || {});

  // --- Requests -----------------------------------------------------------

  // hl=en keeps the count format predictable whatever language the user has.
  const CLIENT = { clientName: "WEB", clientVersion: "2.20261222.00.00", hl: "en", gl: "US" };
  // Selects the channel's search tab: same header, ~35 KB rather than ~760 KB.
  const SMALL_TAB = "EgZzZWFyY2jyBgQKAloA";

  const post = (path, body) => ({
    path: `/youtubei/v1/${path}?prettyPrint=false`,
    body: JSON.stringify({ context: { client: CLIENT }, ...body }),
  });

  YSF.requests = {
    channel: (id) => post("browse", { browseId: id, params: SMALL_TAB }),
    resolve: (path) =>
      post("navigation/resolve_url", { url: "https://www.youtube.com" + encodeURI(path) }),
    video: (videoId) => ({
      path:
        "/oembed?format=json&url=" +
        encodeURIComponent("https://www.youtube.com/watch?v=" + videoId),
    }),
  };

  // --- Count parsing ------------------------------------------------------

  const MULTIPLIERS = [
    [/^(k|thousand|tsd\.?|tausend)$/i, 1e3],
    [/^(m|million|mio\.?|millionen)$/i, 1e6],
    [/^(b|billion|mrd\.?|milliarden?)$/i, 1e9],
  ];
  // The whole string must be a count, so "Road to 5K subscribers!" is rejected.
  const COUNT_RE =
    /^(\d[\d.,' ]*?) ?(k|m|b|thousand|million|billion|tsd\.?|tausend|mio\.?|millionen|mrd\.?|milliarden?)? (?:subscribers?|abonnent(?:en)?)$/i;

  /**
   * "4.36M subscribers", "4,36 Mio. Abonnenten", "12.900 Abonnenten", "1 subscriber"
   * -> { count, max }, or null when the text isn't a recognisable count.
   */
  YSF.parseSubscriberText = (text) => {
    if (typeof text !== "string") return null;
    const clean = text
      .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
      .replace(/[\u2019]/g, "'")
      .replace(/\s+/g, " ")
      .trim();
    const match = clean.match(COUNT_RE);
    if (!match) return null;
    const [, number, unit] = match;

    let count;
    if (unit) {
      // With a unit, a separator can only be a decimal mark.
      if (!/^\d+([.,]\d+)?$/.test(number)) return null;
      const multiplier = MULTIPLIERS.find(([re]) => re.test(unit))[1];
      count = Math.round(parseFloat(number.replace(",", ".")) * multiplier);
    } else {
      // Without one, it can only group thousands.
      if (!/^(\d+|\d{1,3}(?:([.,' ])\d{3})(?:\2\d{3})*)$/.test(number)) return null;
      count = Number(number.replace(/\D/g, ""));
    }
    if (!Number.isSafeInteger(count)) return null;

    const step = 10 ** Math.max(0, String(count).length - 3);
    return { count, max: count % step === 0 ? count + step - 1 : count };
  };

  // --- Response parsing ---------------------------------------------------

  // What a channel header holds besides the subscriber count.
  const OTHER_PART_RE = /^(@\S+|(no|[\d.,]+ ?[kmb]?) videos?)$/i;

  /**
   * Channel response -> { title, handle, count, max }. `count` is null if the
   * channel doesn't show it. `error` is set if that can't be told: "not-found",
   * or "unrecognised" when the response isn't what this code expects. The
   * difference matters: a card is never hidden because of an error.
   */
  YSF.parseChannelResponse = (json, expectedId) => {
    const result = { title: "", handle: "", count: null, max: null };
    const meta = json?.metadata?.channelMetadataRenderer;
    // Never attribute one channel's count to another.
    if (meta?.externalId && meta.externalId !== expectedId) {
      return { ...result, error: "unrecognised" };
    }

    const header = json?.header?.pageHeaderRenderer;
    const legacy = json?.header?.c4TabbedHeaderRenderer;
    result.title = String(meta?.title || header?.pageTitle || legacy?.title || "");

    // Only the channel's own header is read. The body can list other channels
    // together with their counts.
    const texts = [];
    const rows =
      header?.content?.pageHeaderViewModel?.metadata?.contentMetadataViewModel?.metadataRows;
    for (const row of Array.isArray(rows) ? rows : []) {
      for (const part of Array.isArray(row?.metadataParts) ? row.metadataParts : []) {
        texts.push(part?.text?.content, part?.accessibilityLabel);
      }
    }
    const old = legacy?.subscriberCountText;
    texts.push(old?.simpleText, old?.accessibility?.accessibilityData?.label);

    for (const text of texts) {
      if (typeof text !== "string") continue;
      if (!result.handle && /^@\S+$/.test(text.trim())) result.handle = text.trim();
      const parsed = result.count === null ? YSF.parseSubscriberText(text) : null;
      if (parsed) Object.assign(result, parsed);
    }
    if (result.count !== null) return result;

    const alerts = Array.isArray(json?.alerts) ? json.alerts : [];
    if (!json || alerts.some((a) => a?.alertRenderer?.type === "ERROR")) {
      return { ...result, error: "not-found" };
    }
    // "No count" is only believed if everything else in the header makes sense.
    const shown = texts.filter((text) => typeof text === "string");
    const understood = shown.length > 0 && shown.every((text) => OTHER_PART_RE.test(text.trim()));
    return understood ? result : { ...result, error: "unrecognised" };
  };

  YSF.parseResolveResponse = (json) => {
    const id = json?.endpoint?.browseEndpoint?.browseId;
    return YSF.CHANNEL_ID_RE.test(id) ? id : null;
  };

  YSF.parseVideoResponse = (json) =>
    typeof json?.author_url === "string" ? YSF.parseChannelUrl(json.author_url) : null;

  // --- Lookup queue -------------------------------------------------------

  const TRANSIENT_MEMORY_MS = 60_000; // how long a failed lookup is not repeated
  const FAILURES_BEFORE_PAUSE = 5;
  const PAUSE_MS = 5 * 60_000;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /**
   * Runs lookups with a global concurrency limit, sharing identical ones.
   *
   * @param transport (request, hint) => Promise<{ status, text }>; rejects on network failure
   * @param cache     see cache.js
   * @param getSettings () => settings
   * @param onPause   (until) => void; called when YouTube asks to slow down or
   *                  requests keep failing, and all lookups stop for a while
   */
  YSF.SubscriberService = class {
    constructor({ transport, cache, getSettings, onPause = () => {}, retryDelayMs = 1500, now = Date.now }) {
      Object.assign(this, { transport, cache, getSettings, onPause, retryDelayMs, now });
      this.active = 0;
      this.waiting = [];
      this.inFlight = new Map(); // key -> Promise
      this.failures = new Map(); // key -> epoch ms
      this.videoOwners = new Map(); // videoId -> ref; memory only, never stored
      this.blockedUntil = 0; // epoch ms; no requests until then
      this.failuresInARow = 0;
    }

    /**
     * ref: { id } | { path } | { videoId } -> channel entry. Never rejects.
     * `retry` marks a failure that may pass, such as a lost connection.
     */
    async lookup(ref, hint) {
      try {
        const id = await this.#resolve(ref, hint);
        return id ? await this.channel(id, { hint }) : { count: null, error: "not-found" };
      } catch (error) {
        return { count: null, error: String(error?.message || error), retry: !error?.refused };
      }
    }

    /** Entry for a channel ID, from cache unless `force`. Rejects on failure. */
    async channel(id, { force = false, hint } = {}) {
      if (!force) {
        const cached = await this.cache.getChannel(id);
        if (cached) return cached;
      }
      return this.#shared("ch:" + id, force, async () => {
        const json = await this.#request(YSF.requests.channel(id), hint);
        const entry = { id, ...YSF.parseChannelResponse(json, id), fetchedAt: this.now() };
        // Someone refreshing a channel shouldn't lose the count they had.
        if (force && entry.error) throw new Error(entry.error);
        await this.#save(this.cache.putChannel(entry));
        return entry;
      });
    }

    async #resolve(ref, hint) {
      if (ref.id) return ref.id;
      if (ref.videoId) {
        let owner = this.videoOwners.get(ref.videoId);
        if (!owner) {
          owner = await this.#shared("v:" + ref.videoId, false, async () =>
            YSF.parseVideoResponse(await this.#request(YSF.requests.video(ref.videoId), hint)),
          );
          if (!owner) return null;
          if (this.videoOwners.size > 2000) this.videoOwners.clear();
          this.videoOwners.set(ref.videoId, owner);
        }
        return this.#resolve(owner, hint);
      }
      const known = await this.cache.getAlias(ref.path);
      if (known) return known;
      return this.#shared("p:" + ref.path, false, async () => {
        const id = YSF.parseResolveResponse(
          await this.#request(YSF.requests.resolve(ref.path), hint),
        );
        if (id) await this.#save(this.cache.putAlias(ref.path, id));
        return id;
      });
    }

    /** A full or failing disk costs the caching, not the answer. */
    async #save(write) {
      try {
        await write;
      } catch (error) {
        console.warn("Subscriber Filter: couldn't save to the cache:", error);
      }
    }

    #shared(key, force, run) {
      const running = this.inFlight.get(key);
      if (running) return running;
      if (!force && this.now() - (this.failures.get(key) ?? -Infinity) < TRANSIENT_MEMORY_MS) {
        return Promise.reject(new Error("failed recently"));
      }
      const promise = (async () => {
        try {
          const value = await run();
          this.failures.delete(key);
          return value;
        } catch (error) {
          if (this.failures.size > 2000) this.failures.clear();
          // Opening a YouTube tab fixes this one, so allow an immediate retry.
          if (error.message !== "no-youtube-tab") this.failures.set(key, this.now());
          throw error;
        } finally {
          this.inFlight.delete(key);
        }
      })();
      this.inFlight.set(key, promise);
      return promise;
    }

    /** One request, repeated once after a network or server error. */
    async #request(request, hint) {
      for (let attempt = 0; ; attempt++) {
        let failure;
        await this.#acquire();
        try {
          if (this.now() < this.blockedUntil) throw new Error("paused");
          return await this.#attempt(request, hint);
        } catch (error) {
          failure = error;
        } finally {
          this.#release();
        }
        if (!failure.repeat || attempt >= 1) throw failure;
        await sleep(this.retryDelayMs);
      }
    }

    /**
     * Errors may carry `repeat` (worth another try right away) or `refused`
     * (YouTube said no; asking again later won't help).
     */
    async #attempt(request, hint) {
      let response;
      try {
        response = await this.transport(request, hint);
      } catch (error) {
        if (error.message === "no-youtube-tab") throw error;
        throw this.#failed(Object.assign(error, { repeat: true }));
      }
      const { status, text } = response;
      if (status === 429) {
        this.#pause();
        throw new Error("rate limited");
      }
      // Gone, private or malformed: a real answer, just not a useful one.
      if ([400, 401, 404].includes(status)) {
        this.failuresInARow = 0;
        return null;
      }
      if (status !== 200) {
        const kind = status >= 500 ? { repeat: true } : { refused: true };
        throw this.#failed(Object.assign(new Error("HTTP " + status), kind));
      }
      try {
        const json = JSON.parse(text);
        this.failuresInARow = 0;
        return json;
      } catch (error) {
        throw this.#failed(error);
      }
    }

    /** Counts a failure. Many in a row mean the problem isn't one channel. */
    #failed(error) {
      if (++this.failuresInARow >= FAILURES_BEFORE_PAUSE) this.#pause();
      return error;
    }

    #pause() {
      this.blockedUntil = this.now() + PAUSE_MS;
      this.onPause(this.blockedUntil);
    }

    #acquire() {
      if (this.active < this.getSettings().maxConcurrent) {
        this.active++;
        return Promise.resolve();
      }
      return new Promise((resolve) => this.waiting.push(resolve));
    }

    #release() {
      this.active--;
      while (this.waiting.length && this.active < this.getSettings().maxConcurrent) {
        this.active++;
        this.waiting.shift()();
      }
    }
  };

  if (typeof module !== "undefined") module.exports = YSF;
})();
