"use strict";
/*
 * Works out which video and channel(s) a card belongs to.
 *
 * Current cards often have no channel link in the DOM (the avatar is a plain
 * button), so the component's own data is read first: it holds the canonical
 * channel ID. Links are the fallback, and the video ID is the last resort.
 */
(() => {
  const YSF = (globalThis.YSF = globalThis.YSF || {});

  YSF.CARD_SELECTOR = "ytd-rich-item-renderer";
  YSF.SIDEBAR_SELECTOR = "ytd-watch-next-secondary-results-renderer yt-lockup-view-model";

  const isId = (v) => typeof v === "string" && YSF.CHANNEL_ID_RE.test(v);
  const isVideo = (v) => typeof v === "string" && YSF.VIDEO_ID_RE.test(v);
  const list = (v) => (v && typeof v === "object" && v.length > 0 ? Array.from(v) : []);

  /**
   * Renderer data attached to a YouTube element. Firefox content scripts see
   * page properties only through wrappedJSObject. The page controls these
   * values, so everything taken from them is validated before use.
   */
  const elementData = (element) => {
    const raw = element.wrappedJSObject || element;
    for (const read of [
      () => (typeof raw.rawProps?.data === "function" ? raw.rawProps.data() : raw.rawProps?.data),
      () => raw.data,
      () => raw.polymerController?.data,
    ]) {
      try {
        const data = read();
        if (data && typeof data === "object") return data;
      } catch {
        /* page code threw; try the next source */
      }
    }
    return null;
  };

  const tapped = (node) =>
    node?.rendererContext?.commandContext?.onTap?.innertubeCommand;

  const lockupChannels = (lockup) => {
    const meta = lockup.metadata?.lockupMetadataViewModel;
    const image = meta?.image;
    const single = tapped(image?.decoratedAvatarViewModel)?.browseEndpoint?.browseId;
    if (isId(single)) return [single];

    // Collaboration: the avatar stack opens a list of all channels involved.
    const dialog = tapped(image?.avatarStackViewModel)?.showDialogCommand?.panelLoadingStrategy
      ?.inlineContent?.dialogViewModel?.customContent?.listViewModel?.listItems;
    const members = list(dialog)
      .map((item) => tapped(item?.listItemViewModel)?.browseEndpoint?.browseId)
      .filter(isId);
    if (members.length) return members;

    const linked = [];
    for (const row of list(meta?.metadata?.contentMetadataViewModel?.metadataRows)) {
      for (const part of list(row?.metadataParts)) {
        for (const run of list(part?.text?.commandRuns)) {
          linked.push(run?.onTap?.innertubeCommand?.browseEndpoint?.browseId);
        }
      }
    }
    return linked.filter(isId);
  };

  const LOCKUP_KINDS = {
    LOCKUP_CONTENT_TYPE_VIDEO: "video",
    LOCKUP_CONTENT_TYPE_SHORT: "short", // in the sidebar
  };

  const result = (kind, videoId, ids) => ({
    kind,
    videoId,
    refs: ids.length ? [...new Set(ids)].map((id) => ({ id })) : [{ videoId }],
  });

  /** Renderer data -> card, null (not a video), or undefined (not recognised). */
  YSF.parseCardData = (data) => {
    const content = data?.content && typeof data.content === "object" ? data.content : data;
    if (!content) return undefined;

    const lockup = content.lockupViewModel || (content.contentType && content.contentId ? content : null);
    if (lockup) {
      // Playlists, mixes, podcasts and the like are not videos.
      const kind = LOCKUP_KINDS[lockup.contentType];
      if (!kind) return null;
      if (!isVideo(lockup.contentId)) return undefined;
      return result(kind, lockup.contentId, lockupChannels(lockup));
    }

    const short = content.shortsLockupViewModel;
    if (short) {
      const id = short.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId;
      return isVideo(id) ? result("short", id, []) : undefined;
    }

    const video = content.videoRenderer;
    if (video && isVideo(video.videoId)) {
      const byline = video.ownerText || video.longBylineText || video.shortBylineText;
      const ids = list(byline?.runs)
        .map((run) => run?.navigationEndpoint?.browseEndpoint?.browseId)
        .filter(isId);
      return result("video", video.videoId, ids);
    }

    // Ads, posts, games, promos…
    for (const key in content) if (/(Renderer|ViewModel)$/.test(key)) return null;
    return undefined;
  };

  const parseCardDom = (card) => {
    if (card.querySelector("ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer")) return null;
    const short = card.querySelector('a[href^="/shorts/"]');
    if (short) {
      const id = short.getAttribute("href").split(/[/?&#]/)[2];
      return isVideo(id) ? result("short", id, []) : null;
    }
    const link = card.querySelector('a[href^="/watch?"]');
    if (!link) return null;
    const params = new URL(link.getAttribute("href"), "https://www.youtube.com").searchParams;
    const videoId = params.get("v");
    if (!isVideo(videoId) || params.has("list")) return null;

    const refs = new Map();
    for (const a of card.querySelectorAll(
      'a[href^="/@"], a[href^="/channel/"], a[href^="/c/"], a[href^="/user/"]',
    )) {
      const ref = YSF.parseChannelUrl(a.getAttribute("href"));
      if (ref) refs.set(ref.id || ref.path, ref);
    }
    return { kind: "video", videoId, refs: refs.size ? [...refs.values()] : [{ videoId }] };
  };

  /** @returns {{kind: "video"|"short", videoId: string, refs: object[]} | null} */
  YSF.parseCard = (card) => {
    for (const element of [card, card.querySelector("yt-lockup-view-model")]) {
      const data = element && elementData(element);
      if (!data) continue;
      try {
        const parsed = YSF.parseCardData(data);
        if (parsed !== undefined) return parsed;
      } catch {
        /* unexpected shape; fall back to the DOM */
      }
    }
    return parseCardDom(card);
  };

  if (typeof module !== "undefined") module.exports = YSF;
})();
