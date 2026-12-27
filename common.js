"use strict";
/* Shared by the background script, the content script, the settings page and the tests. */
(() => {
  const YSF = (globalThis.YSF = globalThis.YSF || {});

  YSF.DEFAULTS = Object.freeze({
    enabled: true,
    filterHome: true,
    filterSidebar: true,
    filterEndScreen: true,
    stopAutoplay: true,
    minSubscribers: 5000,
    unknownPolicy: "allow", // "allow" | "hide"
    includeShorts: true,
    cacheHours: 24, // lifetimes are always stored in hours…
    cacheUnit: "hours", // …and shown in the unit chosen on the settings page
    unknownCacheHours: 1,
    unknownCacheUnit: "hours",
    maxConcurrent: 3,
    sidebarLookups: 60, // without scrolling further down
    pausedUntil: 0, // epoch ms; filtering is off until then
  });

  /** One on/off setting for each place that is filtered. */
  YSF.PLACE_SETTINGS = Object.freeze(["filterHome", "filterSidebar", "filterEndScreen", "stopAutoplay"]);

  // [min, max] for numeric settings
  YSF.LIMITS = Object.freeze({
    minSubscribers: [0, 1_000_000], // higher would hide nearly every video
    cacheHours: [1, 8760],
    unknownCacheHours: [0.25, 8760],
    maxConcurrent: [1, 6],
    sidebarLookups: [20, 500], // YouTube loads about 20 videos at a time
  });

  YSF.UNIT_HOURS = Object.freeze({ hours: 1, days: 24, weeks: 168 });

  YSF.SETTINGS_KEY = "settings";
  YSF.CHANNEL_PREFIX = "ch:"; // ch:UC...      -> channel entry
  YSF.ALIAS_PREFIX = "alias:"; // alias:/@name -> { id, fetchedAt }

  // YouTube tabs read the whole cache before they can filter, so its size matters:
  // about 0.1 s for 5,000 channels, but 0.5 s for 20,000 (measured in Firefox 162).
  YSF.MAX_CACHED = 5000;

  // allow:UC… -> { id, title, handle, addedAt }. The whitelist is the user's own
  // data: it never expires and is not part of the cache.
  YSF.ALLOW_PREFIX = "allow:";

  YSF.CHANNEL_ID_RE = /^UC[\w-]{22}$/;
  YSF.VIDEO_ID_RE = /^[\w-]{11}$/;

  YSF.normalizeSettings = (raw) => {
    const s = { ...YSF.DEFAULTS, ...(raw && typeof raw === "object" ? raw : {}) };
    for (const [key, [min, max]] of Object.entries(YSF.LIMITS)) {
      const n = Number(s[key]);
      s[key] = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : YSF.DEFAULTS[key];
    }
    s.minSubscribers = Math.round(s.minSubscribers);
    s.maxConcurrent = Math.round(s.maxConcurrent);
    s.sidebarLookups = Math.round(s.sidebarLookups);
    for (const key of ["cacheUnit", "unknownCacheUnit"]) {
      if (!Object.hasOwn(YSF.UNIT_HOURS, s[key])) s[key] = "hours";
    }
    for (const key of ["enabled", ...YSF.PLACE_SETTINGS, "includeShorts"]) s[key] = s[key] !== false;
    s.unknownPolicy = s.unknownPolicy === "hide" ? "hide" : "allow";
    s.pausedUntil = Number(s.pausedUntil) || 0;
    return s;
  };

  YSF.isFiltering = (settings, now = Date.now()) =>
    settings.enabled && settings.pausedUntil <= now;

  const ERROR_HOURS = 1; // at most, so a temporary problem can't linger

  YSF.isFresh = (entry, settings, now = Date.now()) => {
    if (!entry || !Number.isFinite(entry.fetchedAt)) return false;
    // An alias has no `count` property and lives as long as a successful result.
    let hours = entry.count === null ? settings.unknownCacheHours : settings.cacheHours;
    if (entry.error) hours = Math.min(hours, ERROR_HOURS);
    const age = now - entry.fetchedAt;
    return age >= 0 && age < hours * 3_600_000;
  };

  /**
   * "/@name", "/channel/UC…", "/c/name", "/user/name" (also as absolute YouTube
   * URLs) -> { id } or { path }. Anything else -> null.
   */
  YSF.parseChannelUrl = (href) => {
    let url;
    try {
      url = new URL(href, "https://www.youtube.com");
    } catch {
      return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!/^(www\.|m\.)?youtube\.com$/.test(url.hostname)) return null;
    const direct = url.pathname.match(/^\/channel\/(UC[\w-]{22})(?:\/|$)/);
    if (direct) return { id: direct[1] };
    const named = url.pathname.match(/^\/(@[^/]+|(?:c|user)\/[^/]+)(?:\/|$)/);
    if (!named) return null;
    let name = named[1];
    try {
      name = decodeURIComponent(name);
    } catch {
      /* keep the raw form */
    }
    return { path: "/" + name.toLowerCase() };
  };

  /** What someone types to name a channel: a link, an @handle or a channel ID. */
  YSF.parseChannelInput = (text) => {
    const input = String(text).trim();
    if (YSF.CHANNEL_ID_RE.test(input)) return { id: input };
    if (/^@[^\s/]+$/.test(input)) return YSF.parseChannelUrl("/" + input);
    if (/^(https?:\/\/)?((www|m)\.)?youtube\.com\//i.test(input)) {
      return YSF.parseChannelUrl(/^https?:/i.test(input) ? input : "https://" + input);
    }
    return null;
  };

  YSF.allowEntry = ({ id, title = "", handle = "" }, now = Date.now()) => ({
    [YSF.ALLOW_PREFIX + id]: { id, title, handle, addedAt: now },
  });

  /**
   * YouTube shortens counts to three significant digits, rounding down, so
   * "12.3K" means 12,300–12,399. `max` is the top of that range. Hiding requires
   * the whole range to be below the threshold, so rounding never hides a
   * channel that might qualify.
   */
  YSF.isBelow = (entry, minimum) => entry.count !== null && (entry.max ?? entry.count) < minimum;

  /**
   * Decide one card. `entries` has one item per channel (collaborations have
   * several): a channel entry, { allowed: true } for a whitelisted channel, or
   * undefined while its lookup is pending.
   * A card is hidden only if every channel on it fails.
   * @returns {"show"|"hide"|"pending"}
   */
  YSF.decide = (entries, settings) => {
    if (!entries.length) return "show";
    let pending = false;
    for (const entry of entries) {
      if (entry === undefined) {
        pending = true;
      } else if (entry.allowed) {
        return "show";
      } else if (entry.count === null) {
        // A failed request says nothing about the channel, so it never hides.
        if (settings.unknownPolicy === "allow" || entry.error) return "show";
      } else if (!YSF.isBelow(entry, settings.minSubscribers)) {
        return "show";
      }
    }
    return pending ? "pending" : "hide";
  };

  if (typeof module !== "undefined") module.exports = YSF;
})();
