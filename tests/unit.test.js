"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const YSF = require("../common.js");
require("../subscriber-service.js");
require("../cache.js");
require("../card-parser.js");
const make = require("./builders.js");

const count = (text) => YSF.parseSubscriberText(text)?.count ?? null;
const settings = (over) => YSF.normalizeSettings(over);

test("parses counts as shown on real channel pages", () => {
  const cases = [
    // English / German text, as shown on youtube.com
    ["1 subscriber", 1], ["1 Abonnent", 1],
    ["935 subscribers", 935], ["935 Abonnenten", 935],
    ["1.1K subscribers", 1100], ["1100 Abonnenten", 1100],
    ["4.91K subscribers", 4910], ["4910 Abonnenten", 4910], ["4.910 Abonnenten", 4910],
    ["5.34 thousand subscribers", 5340], ["5.340 Abonnenten", 5340],
    ["12.9K subscribers", 12900], ["12.900 Abonnenten", 12900],
    ["411K subscribers", 411000], ["411.000 Abonnenten", 411000],
    ["2.6 million subscribers", 2600000], ["2,6 Millionen Abonnenten", 2600000],
    ["4.36M subscribers", 4360000], ["4,36\u00a0Mio.\u00a0Abonnenten", 4360000],
    ["\u2068499M subscribers\u2069", 499000000],
    ["4,990 subscribers", 4990], ["1.234.567 Abonnenten", 1234567], ["1,2 Mrd. Abonnenten", 1200000000],
  ];
  for (const [text, expected] of cases) assert.equal(count(text), expected, text);
});

test("anything that isn't a count is unknown, never zero", () => {
  for (const text of ["", "137 videos", "1 Video", "No subscribers", "Keine Abonnenten", "@5Ksubscribers",
    "Road to 5K subscribers", "5K subscribers special", "subscribers", "4.5 subscribers",
    "1.23.4 Abonnenten", "1.234.567K subscribers", null, undefined, 5]) {
    assert.equal(YSF.parseSubscriberText(text), null, String(text));
  }
});

test("rounding never hides a channel that might qualify", () => {
  const below = (text, min) => YSF.isBelow(YSF.parseSubscriberText(text), min);
  assert.equal(below("4.99K subscribers", 5000), true); // at most 4,999
  assert.equal(below("5K subscribers", 5000), false);
  assert.equal(below("12.3K subscribers", 12350), false); // 12,300–12,399
  assert.equal(below("12.3K subscribers", 12400), true);
  assert.equal(below("999 subscribers", 1000), true);
});

test("channel response: header only, matching channel only", () => {
  const id = make.id(1);
  const ok = YSF.parseChannelResponse(make.channelResponse(id, "4.91K subscribers"), id);
  assert.deepEqual([ok.count, ok.max, ok.handle], [4910, 4919, "@handle001"]);
  assert.equal(YSF.parseChannelResponse(make.channelResponse(id, null), id).count, null);
  assert.equal(YSF.parseChannelResponse(make.channelResponse(id, "5K subscribers"), make.id(2)).count, null);
  // As answered on youtube.com for channels without a count, and for missing ones
  const header = (...rows) => ({ header: { pageHeaderRenderer: { content: { pageHeaderViewModel: { metadata: {
    contentMetadataViewModel: { metadataRows: rows.map((text) => ({ metadataParts: [{ text: { content: text } }] })) },
  } } } } } });
  const error = (json) => YSF.parseChannelResponse(json, id).error;
  assert.equal(error(header("@name", "2 videos")), undefined);
  assert.equal(error(header("1K videos")), undefined);
  assert.equal(error(header("No videos")), undefined);
  assert.equal(error({ header: { c4TabbedHeaderRenderer: {} }, alerts: [{ alertRenderer: { type: "ERROR" } }] }), "not-found");
  assert.equal(error(null), "not-found");
  // Changed formats
  assert.equal(error({ header: { somethingNew: {} } }), "unrecognised");
  assert.equal(error(header("@name", "4.9K followers", "2 videos")), "unrecognised");
  assert.equal(error(header()), "unrecognised");
  const strict = settings({ unknownPolicy: "hide" });
  assert.equal(YSF.decide([YSF.parseChannelResponse({}, id)], strict), "show");
  assert.equal(YSF.decide([YSF.parseChannelResponse(header("@name", "2 videos"), id)], strict), "hide");

  for (const junk of [null, {}, { header: { pageHeaderRenderer: { content: { pageHeaderViewModel: { metadata: { contentMetadataViewModel: { metadataRows: "x" } } } } } } }]) {
    assert.equal(YSF.parseChannelResponse(junk, id).count, null);
  }
});

test("channel URLs", () => {
  const id = make.id(7);
  assert.deepEqual(YSF.parseChannelUrl(`/channel/${id}/videos`), { id });
  assert.deepEqual(YSF.parseChannelUrl("/@Fireship/videos?x=1"), { path: "/@fireship" });
  assert.deepEqual(YSF.parseChannelUrl("https://www.youtube.com/@M%C3%BCller"), { path: "/@müller" });
  assert.deepEqual(YSF.parseChannelUrl("/c/Name"), { path: "/c/name" });
  assert.deepEqual(YSF.parseChannelUrl("/user/Name"), { path: "/user/name" });
  for (const bad of ["/watch?v=jNQXAC9IVRw", "https://evil.example/@x", "javascript:alert(1)", "/channel/UCshort"]) {
    assert.equal(YSF.parseChannelUrl(bad), null, bad);
  }
});

test("decisions", () => {
  const n = (c) => ({ count: c });
  const s = settings();
  assert.equal(YSF.decide([n(4999)], s), "hide");
  assert.equal(YSF.decide([n(5000)], s), "show");
  assert.equal(YSF.decide([n(null)], s), "show");
  assert.equal(YSF.decide([undefined], s), "pending");
  assert.equal(YSF.decide([], s), "show");
  assert.equal(YSF.decide([n(10), n(90000)], s), "show"); // collaboration
  assert.equal(YSF.decide([n(10), n(20)], s), "hide");
  assert.equal(YSF.decide([n(10), undefined], s), "pending");
  const strict = settings({ unknownPolicy: "hide" });
  assert.equal(YSF.decide([n(null)], strict), "hide");
  assert.equal(YSF.decide([{ count: null, error: "offline" }], strict), "show");
});

test("whitelisted channels are always shown", () => {
  const strict = settings({ unknownPolicy: "hide" });
  assert.equal(YSF.decide([{ allowed: true }], strict), "show");
  assert.equal(YSF.decide([undefined, { count: 5 }, { allowed: true }], strict), "show");
});

test("channels typed by hand", () => {
  const id = make.id(7);
  const ok = [
    [` ${id} `, { id }], ["@Fireship", { path: "/@fireship" }],
    ["youtube.com/@Fireship", { path: "/@fireship" }], ["https://m.youtube.com/c/Name/videos", { path: "/c/name" }],
    [`https://www.youtube.com/channel/${id}?x=1`, { id }],
  ];
  for (const [text, expected] of ok) assert.deepEqual(YSF.parseChannelInput(text), expected, text);
  for (const bad of ["", "Fireship", "@", "@a b", "https://example.com/@x", "youtube.com/watch?v=jNQXAC9IVRw"]) {
    assert.equal(YSF.parseChannelInput(bad), null, bad);
  }
});

test("card data", () => {
  const a = make.id(1), b = make.id(2), v = "jNQXAC9IVRw";
  assert.deepEqual(YSF.parseCardData(make.videoCard(v, a)).refs, [{ id: a }]);
  assert.deepEqual(YSF.parseCardData(make.collabCard(v, [a, b])).refs, [{ id: a }, { id: b }]);
  assert.deepEqual(YSF.parseCardData(make.bareCard(v)).refs, [{ videoId: v }]);
  assert.deepEqual(YSF.parseCardData(make.shortCard(v)), { kind: "short", videoId: v, refs: [{ videoId: v }] });
  assert.equal(YSF.parseCardData(make.playlistCard(a)), null);
  assert.equal(YSF.parseCardData({ content: { adSlotRenderer: {} } }), null);
  assert.equal(YSF.parseCardData({ content: { postRenderer: {} } }), null);
  assert.equal(YSF.parseCardData({}), undefined);
});

test("Shorts in the sidebar name their channel", () => {
  const a = make.id(1), v = "jNQXAC9IVRw";
  assert.deepEqual(YSF.parseCardData(make.sidebarShort(v, a)), { kind: "short", videoId: v, refs: [{ id: a }] });
});

test("watch page data: channels of suggested videos", () => {
  const a = make.id(1), b = make.id(2);
  const [v1, v2, v3, v4, next] = ["1", "2", "3", "4", "5"].map((n) => n.repeat(11));
  const data = make.watchData([[v1, a], [v2, null], [v3, a, null], [v4, a, b], ["bad id", a]], [next, b]);
  // Half-known collaborations are marked: one small channel mustn't hide a big one.
  assert.deepEqual([...YSF.parseWatchData(data)], [[v1, [a]], [v2, null], [v3, null], [v4, [a, b]], [next, [b]]]);
  for (const odd of [null, {}, { playerOverlays: 5 }]) assert.equal(YSF.parseWatchData(odd).size, 0);
});

test("links in the player", () => {
  const v = "jNQXAC9IVRw", collab = "ccccccccccc", refs = [{ id: make.id(1) }];
  const known = { kind: "short", videoId: v, refs };
  const link = (href, list = false) => ({ getAttribute: () => href, closest: () => (list ? {} : null) });
  const parse = (...args) => YSF.parsePlayerLink(link(...args), new Map([[v, known], [collab, null]]));
  assert.deepEqual(parse("https://www.youtube.com/watch?v=" + v), known);
  assert.equal(parse("/watch?v=" + collab), null);
  assert.deepEqual(parse("/watch?v=aaaaaaaaaaa"), { kind: "video", videoId: "aaaaaaaaaaa", refs: [{ videoId: "aaaaaaaaaaa" }] });
  assert.equal(parse("/shorts/aaaaaaaaaaa").kind, "short");
  assert.equal(parse(`/watch?v=${v}&list=PL1`), null);
  assert.equal(parse("/watch?v=" + v, true), null);
  assert.equal(parse(null), null);
});

test("settings are validated", () => {
  const s = settings({ minSubscribers: "abc", maxConcurrent: 99, cacheHours: -1, unknownPolicy: "?" });
  assert.deepEqual([s.minSubscribers, s.maxConcurrent, s.cacheHours, s.unknownPolicy], [5000, 6, 1, "allow"]);
  assert.equal(settings({ minSubscribers: 5_000_000 }).minSubscribers, 1_000_000);
  assert.equal(settings({ cacheHours: 48 }).cacheUnit, "hours"); // saved before units existed
  assert.equal(settings({ cacheUnit: "days" }).cacheUnit, "days");
  assert.equal(settings({ minSubscribers: 1 }).filterSidebar, true); // saved before places existed
  assert.deepEqual([undefined, 5, 90.4, 9999].map((n) => settings(n && { sidebarLookups: n }).sidebarLookups), [60, 20, 90, 500]);
  assert.equal(settings({ stopAutoplay: false }).stopAutoplay, false);
  assert.equal(settings({ cacheUnit: "toString" }).cacheUnit, "hours");
});

// --- Service and cache ----------------------------------------------------

function setup({ respond, over = {} } = {}) {
  const store = {};
  const storage = {
    get: async (key) => (key === null ? { ...store } : key in store ? { [key]: store[key] } : {}),
    set: async (o) => void Object.assign(store, structuredClone(o)),
    remove: async (keys) => keys.forEach((k) => delete store[k]),
  };
  const env = { store, time: 1e12, calls: [], active: 0, peak: 0 };
  const getSettings = () => settings(over);
  const now = () => env.time;
  const cache = new YSF.ChannelCache({ storage, getSettings, now });
  const transport = async (request) => {
    env.calls.push(request);
    env.peak = Math.max(env.peak, ++env.active);
    await new Promise((r) => setTimeout(r, 2));
    env.active--;
    return respond(request, env.calls.length);
  };
  env.cache = cache;
  env.service = new YSF.SubscriberService({ transport, cache, getSettings, now, retryDelayMs: 1 });
  return env;
}
const json = (value) => ({ status: 200, text: JSON.stringify(value) });
const byId = (text) => (request) => {
  const id = JSON.parse(request.body).browseId;
  return json(make.channelResponse(id, text));
};

test("never more than three requests at once, identical lookups shared", async () => {
  const env = setup({ respond: byId("10K subscribers") });
  const refs = Array.from({ length: 20 }, (_, i) => ({ id: make.id(i % 10) }));
  const results = await Promise.all(refs.map((r) => env.service.lookup(r)));
  assert.equal(env.calls.length, 10);
  assert.equal(env.peak, 3);
  assert.ok(results.every((r) => r.count === 10000));
});

test("cache lifetimes: 24 h for counts, 1 h for unknown", async () => {
  for (const [text, hours] of [["10K subscribers", 24], [null, 1]]) {
    const env = setup({ respond: byId(text) });
    const ref = { id: make.id(1) };
    await env.service.lookup(ref);
    env.time += hours * 3.6e6 - 1;
    await env.service.lookup(ref);
    assert.equal(env.calls.length, 1);
    env.time += 1;
    await env.service.lookup(ref);
    assert.equal(env.calls.length, 2);
  }
});

test("errors are kept for an hour at most, whatever the settings", async () => {
  const env = setup({ respond: () => json({ header: { somethingNew: {} } }), over: { unknownCacheHours: 720 } });
  const ref = { id: make.id(1) };
  await env.service.lookup(ref);
  env.time += 3.6e6 - 1;
  assert.equal((await env.service.lookup(ref)).error, "unrecognised");
  assert.equal(env.calls.length, 1);
  env.time += 1;
  await env.service.lookup(ref);
  assert.equal(env.calls.length, 2);
});

test("handles resolve to the same entry as the channel ID; videos resolve through oEmbed", async () => {
  const id = make.id(5);
  const env = setup({
    respond: (r) =>
      r.path.startsWith("/oembed") ? json({ author_url: "https://www.youtube.com/@Some" })
      : r.path.includes("resolve_url") ? json({ endpoint: { browseEndpoint: { browseId: id } } })
      : json(make.channelResponse(id, "42 subscribers")),
  });
  assert.equal((await env.service.lookup({ videoId: "jNQXAC9IVRw" })).count, 42);
  await env.service.lookup({ path: "/@some" });
  await env.service.lookup({ id });
  assert.equal(env.calls.length, 3);
  assert.deepEqual(Object.keys(env.store).sort(), ["alias:/@some", "ch:" + id]);
});

test("one retry on failure; failures are not cached as results", async () => {
  const flaky = setup({ respond: (r, n) => (n === 1 ? { status: 503, text: "" } : byId("7K subscribers")(r)) });
  assert.equal((await flaky.service.lookup({ id: make.id(1) })).count, 7000);

  const down = setup({ respond: () => { throw new Error("offline"); } });
  const failed = await down.service.lookup({ id: make.id(1) });
  assert.equal(failed.count, null);
  assert.ok(failed.error);
  assert.equal(failed.retry, true);
  assert.deepEqual(down.store, {});
  await down.service.lookup({ id: make.id(1) });
  assert.equal(down.calls.length, 2); // not hammered
  down.time += 61_000;
  await down.service.lookup({ id: make.id(1) });
  assert.equal(down.calls.length, 4);
});

test("HTTP 429 stops all requests for a while", async () => {
  const env = setup({ respond: () => ({ status: 429, text: "" }), over: { maxConcurrent: 1 } });
  let reported = 0;
  env.service.onPause = (until) => (reported = until);
  await Promise.all([1, 2, 3, 4].map((n) => env.service.lookup({ id: make.id(n) })));
  assert.equal(env.calls.length, 1);
  assert.equal(reported, env.time + 5 * 60_000);
});

test("requests that keep failing pause all lookups", async () => {
  let ok = false;
  const env = setup({ respond: (r) => (ok ? byId("7K subscribers")(r) : { status: 503, text: "" }) });
  const ask = () => Promise.all(Array.from({ length: 30 }, (_, n) => env.service.lookup({ id: make.id(n) })));
  assert.ok((await ask()).every((entry) => entry.retry));
  assert.ok(env.calls.length <= 7, `${env.calls.length} requests`); // 5, plus those already on their way
  const before = env.calls.length;
  env.time += 4 * 60_000;
  await ask();
  assert.equal(env.calls.length, before);
  ok = true;
  env.time += 2 * 60_000;
  assert.ok((await ask()).every((entry) => entry.count === 7000));
});

test("a refusal is not worth retrying, and unreadable answers count as failures", async () => {
  const refused = setup({ respond: () => ({ status: 403, text: "" }) });
  assert.equal((await refused.service.lookup({ id: make.id(1) })).retry, false);
  assert.equal(refused.calls.length, 1);
  const garbled = setup({ respond: () => ({ status: 200, text: "<html>" }), over: { maxConcurrent: 1 } });
  for (let n = 0; n < 9; n++) await garbled.service.lookup({ id: make.id(n) });
  assert.equal(garbled.calls.length, 5);
});

test("refresh bypasses the cache; clear and prune leave settings and whitelist alone", async () => {
  const env = setup({ respond: (r, n) => byId(n === 1 ? "4K subscribers" : "6K subscribers")(r) });
  const id = make.id(1);
  env.store.settings = { enabled: true };
  Object.assign(env.store, YSF.allowEntry({ id, title: "Kept" }, 1)); // very old, never expires
  await env.service.lookup({ id });
  assert.equal((await env.service.channel(id, { force: true })).count, 6000);
  await env.cache.prune();
  assert.equal(Object.keys(env.store).length, 3);
  env.time += 25 * 3.6e6;
  await env.cache.prune();
  assert.deepEqual(Object.keys(env.store), ["settings", "allow:" + id]);
  await env.service.lookup({ id });
  await env.cache.clear();
  assert.deepEqual(Object.keys(env.store), ["settings", "allow:" + id]);
});

test("a refresh without a usable answer keeps the old count", async () => {
  const id = make.id(1);
  for (const bad of [{ status: 404, text: "" }, json({ header: {} })]) {
    const env = setup({ respond: (r, n) => (n === 1 ? byId("90K subscribers")(r) : bad) });
    await env.service.lookup({ id });
    await assert.rejects(env.service.channel(id, { force: true }));
    assert.equal(env.store["ch:" + id].count, 90000);
  }
});

test("a cache that can't be written doesn't lose the answer", async (t) => {
  t.mock.method(console, "warn", () => {});
  const env = setup({ respond: byId("40 subscribers") });
  env.cache.putChannel = async () => { throw new Error("quota"); };
  assert.equal((await env.service.lookup({ id: make.id(1) })).count, 40);
});

test("only the most recent channels stay cached; the whitelist is never trimmed", async () => {
  const env = setup({});
  const extra = 3;
  for (let i = 0; i < YSF.MAX_CACHED + extra; i++) {
    const fetchedAt = env.time - i; // the higher the number, the older
    env.store["ch:" + make.id(i)] = { id: make.id(i), count: 1, fetchedAt };
    env.store["alias:/@c" + i] = { id: make.id(i), fetchedAt };
    Object.assign(env.store, YSF.allowEntry({ id: make.id(i) }, 1));
  }
  await env.cache.prune();
  const count = (prefix) => Object.keys(env.store).filter((key) => key.startsWith(prefix)).length;
  assert.deepEqual(["ch:", "alias:", "allow:"].map(count), [YSF.MAX_CACHED, YSF.MAX_CACHED, YSF.MAX_CACHED + extra]);
  assert.ok(env.store["ch:" + make.id(YSF.MAX_CACHED - 1)]);
  assert.equal(env.store["ch:" + make.id(YSF.MAX_CACHED)], undefined);
});

test("requests carry no key and stay on YouTube", () => {
  for (const r of [YSF.requests.channel(make.id(1)), YSF.requests.resolve("/@müller"), YSF.requests.video("jNQXAC9IVRw")]) {
    assert.match(r.path, /^\/(youtubei|oembed)/);
    assert.doesNotMatch(r.path, /key=/);
  }
});
