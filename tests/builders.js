"use strict";
/* Minimal copies of the response and card shapes seen on youtube.com. */
const tap = (id) => ({
  rendererContext: { commandContext: { onTap: { innertubeCommand: { browseEndpoint: { browseId: id } } } } },
});
const lockup = (videoId, image, extra = {}) => ({
  content: {
    lockupViewModel: {
      contentId: videoId,
      contentType: "LOCKUP_CONTENT_TYPE_VIDEO",
      metadata: { lockupMetadataViewModel: { image } },
      ...extra,
    },
  },
});
const byline = (ids) => ({
  runs: ids.map((id) => ({ text: "x", navigationEndpoint: id ? { browseEndpoint: { browseId: id } } : undefined })),
});
module.exports = {
  id: (n) => "UC" + String(n).padStart(22, "0"),
  videoCard: (videoId, id) => lockup(videoId, { decoratedAvatarViewModel: tap(id) }),
  bareCard: (videoId) => lockup(videoId, undefined),
  playlistCard: (id) =>
    lockup("PL123", { decoratedAvatarViewModel: tap(id) }, { contentType: "LOCKUP_CONTENT_TYPE_PLAYLIST" }),
  collabCard: (videoId, ids) =>
    lockup(videoId, {
      avatarStackViewModel: {
        rendererContext: { commandContext: { onTap: { innertubeCommand: { showDialogCommand: {
          panelLoadingStrategy: { inlineContent: { dialogViewModel: { customContent: { listViewModel: {
            listItems: ids.map((id) => ({ listItemViewModel: tap(id) })),
          } } } } },
        } } } } },
      },
    }),
  sidebarShort: (videoId, id) =>
    lockup(videoId, { decoratedAvatarViewModel: tap(id) }, { contentType: "LOCKUP_CONTENT_TYPE_SHORT" }).content.lockupViewModel,
  // [videoId, ...channel IDs]; null stands for a channel named without its ID
  watchData: (suggestions, [nextId, ...nextOwners]) => ({ playerOverlays: { playerOverlayRenderer: {
    endScreen: { watchNextEndScreenRenderer: { results: suggestions.map(([videoId, ...owners]) => ({
      endScreenVideoRenderer: { videoId, shortBylineText: byline(owners) },
    })) } },
    autoplay: { playerOverlayAutoplayRenderer: { videoId: nextId, byline: byline(nextOwners) } },
  } } }),
  shortCard: (videoId) => ({
    content: { shortsLockupViewModel: { onTap: { innertubeCommand: { reelWatchEndpoint: { videoId } } } } },
  }),
  channelResponse: (id, countText, label) => ({
    metadata: { channelMetadataRenderer: { externalId: id, title: "Channel " + id.slice(-3) } },
    header: { pageHeaderRenderer: { pageTitle: "x", content: { pageHeaderViewModel: { metadata: {
      contentMetadataViewModel: { metadataRows: [
        { metadataParts: [{ text: { content: "@handle" + id.slice(-3) } }] },
        { metadataParts: [
          ...(countText ? [{ text: { content: countText }, accessibilityLabel: label }] : []),
          { text: { content: "137 videos" } },
        ] },
      ] },
    } } } } },
    contents: { related: [{ subscriberCountText: { simpleText: "9M subscribers" } }] },
  }),
};
