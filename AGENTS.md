# AGENTS.md

Context for anyone, human or AI, changing this repository. `README.md` covers what the add-on
does, how to install it and how to release it; this file covers what isn't obvious from the code.

## Keep the documentation current

**A change isn't finished until `README.md` and this file match it.** Update them in the same
commit as the code, without being asked, and check them before every commit:

- `README.md`: anything a user can notice. What is filtered and where, settings and their
  defaults, limits, privacy, installation, and the release process. Also the file table and
  "How it works" when files or their roles change.
- This file: requirements, architecture, what was learned about YouTube, and what has or hasn't
  been verified. Correct or remove statements that no longer hold instead of adding to them.

If a change needs neither, for example a pure refactoring, leave both alone.

## Requirements to preserve

- Firefox only, Manifest V3, plain JavaScript. No bundler, no runtime dependencies.
- Independent of BlockTube: don't use, modify or integrate it.
- Filters the homepage (path exactly `/`) and, on `/watch` and `/live/…`, the sidebar, the
  suggestions after a video and autoplay's next video. Nothing else. Each has its own setting, on
  by default.
- Autoplay is only ever cancelled, never redirected, and never in a playlist or mix.
- Default minimum 5,000. Strictly below is hidden; equal or above is shown.
- **Unknown is never zero.** A missing, hidden or unparsable count is `null` and is shown by
  default. A failed request or an unrecognised response always shows the video, even with "hide
  unknown" on. Otherwise a change at YouTube could hide the entire homepage.
- No API key, third-party server, analytics, cookies, `eval` or remote code. Requests use
  `credentials: "omit"`. The only permissions are `storage` and `https://www.youtube.com/*`.
- Defaults: counts cached 24 h, unknown results 1 h, three lookups at once.
- Video IDs are never written to storage; that would amount to browsing history.
- Keep personal details out of the repository: names, emails, local paths, collected account data.

## Architecture

```
content.js ──"ysf:lookup"──▶ background.js ─▶ SubscriberService (queue) ─▶ ChannelCache
     ▲                                              │
     └───────────"ysf:fetch" (does the request)◀────┘
```

- `background.js` owns the queue, so limits, de-duplication and cache writes span all tabs.
- The **YouTube tab makes the requests**, through `content.fetch`, so they are same-origin. A
  request from the background page would carry a `moz-extension://` origin, which YouTube may
  reject (not tested). Refreshing a channel from the settings therefore needs an open YouTube tab.
- `content.js` keeps a copy of the cache in memory so cached channels are decided synchronously
  in the MutationObserver callback, before the card is painted. Don't make that path async.
- `PLACES` in `content.js` lists where videos are filtered. `html[data-ysf-active]` holds the
  names of the active ones, and `content.css` only acts on those.
- Links in the player are decided about a second after they change, not in the callback: they are
  in the page long before they are visible, and their channels come from data that arrives later.
- Hidden sidebar cards make YouTube load more, without anyone scrolling. `sidebarLookups`
  bounds the lookups this causes. Don't remove it.
- Files are classic scripts that attach to `globalThis.YSF`, so the background script, content
  script, settings page and Node tests can all load them. Load order is set in `manifest.json`.
- Storage keys: `settings`, `ch:<channel ID>`, `alias:<lowercase path>`, `allow:<channel ID>`.
  Existing users have data in this format; keep it readable or migrate it.
- `allow:` entries are the whitelist. They are permanent user data: expiry, clearing the cache
  and restoring defaults must never remove them. Whitelisted channels are shown without a lookup.
- Firefox unloads the background script after about 30 idle seconds, and its variables with it.
  Anything that must outlast that belongs in `storage.session` (until Firefox closes) or
  `storage.local`. The pause after a rate limit or repeated failures is in `storage.session` as `blockedUntil`.
- `prune()` keeps the 5,000 newest cache entries (`MAX_CACHED`), because every YouTube tab reads
  the whole cache before it can filter. The whitelist is exempt.
- Cache lifetimes are always stored in hours; `cacheUnit` and `unknownCacheUnit` only control how
  the settings page displays them.

## What was learned about YouTube (December 2026)

Observed on the live site. None of it is documented, so check again before relying on it.

- **Channel HTML pages don't work.** A cookie-free request fails from the EU, apparently because
  of a redirect to the consent page. Don't go back to parsing `/about`.
- **Counts:** `POST /youtubei/v1/browse` with a channel ID needs no key or cookies. The `params`
  value selects the search tab: the same header in about 35 KB instead of 760 KB. A client
  version almost two years old still worked, so the hard-coded one needn't track releases.
- **Read only the page header.** The body of a full response lists other channels with their
  own counts. The channel ID in the response is compared with the one requested.
- **Count format:** requests ask for `hl=en` ("4.91K subscribers"). German is parsed as well
  ("4910 Abonnenten", "4.910 Abonnenten", "4,36 Mio. Abonnenten"). If the count is hidden, the
  header has only the video count; "3 videos" must not be read as subscribers.
- **Rounding:** three significant digits, rounded down. Entries store `count` and `max` (the top
  of the range), and a card is hidden only if `max` is below the minimum.
- **Cards often have no channel link in the DOM.** The ID comes from the component's data:
  `element.wrappedJSObject.rawProps.data()` on `ytd-rich-item-renderer`. That data belongs to the
  page, so validate everything taken from it.
- **Shorts** carry no channel at all. `/oembed` gives the channel handle for a video ID;
  `navigation/resolve_url` turns a handle, `/c/` or `/user/` path into a channel ID.
- **Collaborations** have an avatar stack listing several channels. Hide only if all are below.
- **Visited pages stay in the document**, hidden, after navigating back to the homepage. Only cards
  inside `ytd-browse[page-subtype="home"]` count.
- **Elements are reused** for other videos, so state is tied to the card's content, not the element.
- **Sidebar:** plain `yt-lockup-view-model` cards with the same data as on the homepage. Shorts
  are `LOCKUP_CONTENT_TYPE_SHORT` there and do carry a channel. Hiding all cards made YouTube
  load 128 more within seconds.
- **After a video:** twelve `.ytp-modern-videowall-still` links in `.ytp-fullscreen-grid`, created
  while the video plays. CSS shows the first three by `:nth-child`, four from 2200 px, so hiding
  one leaves a gap unless another is revealed. They hold a video ID and a channel name, no ID.
- **Watch page data:** `ytd-watch-flexy`'s `data` has the end-screen and autoplay videos with their
  channel IDs, but none for collaborations. Those are judged by their sidebar card or shown;
  oEmbed names only the uploader. The data follows navigation; `ytInitialData` does not.
- **Livestreams:** a link to `/live/<video ID>` keeps that address and shows a normal watch page.
  Within YouTube, livestreams open on `/watch`.
- **Autoplay:** the countdown is in the page all along, hidden by an inline style. Clicking its
  Cancel button from a script works and brings up the suggestions.
- **Grid margins:** the first card in each row has no left margin. Hiding cards moves others
  between rows, so `content.css` evens the margins out. Without that rule the columns go jagged.

## Checks

    npm ci --ignore-scripts    # once, for lint and build
    npm test        # after every change
    npm run lint    # must stay at 0 errors, 0 warnings

- Run `tests/e2e/test_firefox.py` after changing `content.js`, `content.css`, `card-parser.js`,
  `background.js`, the settings page or the manifest. The command is in `README.md`. GitHub
  runs it on every push, and a release is only signed if it passes. It uses
  `tests/e2e/fake_youtube.py`, so passing doesn't prove that the add-on works on today's YouTube.
- When YouTube's data changes, look at real responses first, then update the parser together
  with `tests/builders.js` and the page in `fake_youtube.py`.
- **Not verified during development:** the add-on running on a real, filled homepage. Signed-out
  sessions get an empty one. Card data was checked on live sidebar and channel-page cards.
  The watch page was inspected signed out, in a Chromium browser, not in Firefox. Its fullscreen
  view and signed-in version haven't been checked.

## Packaging and releases

- `web-ext-config.cjs` holds the options for `lint`, `build` and `sign`. **Add every new
  development-only file or folder to its `ignoreFiles`**, or it ships inside the add-on. The file
  runs as code in the release job, so keep it to plain settings.
- `web-ext` and everything it depends on are fixed by `package-lock.json`, because the release job
  holds the Mozilla credentials and can write to the repository. In workflows use
  `npm ci --ignore-scripts`, never `npx` or `npm install`, and keep `persist-credentials: false`.
  To update it: `npm install --save-dev --save-exact --ignore-scripts web-ext@<version>`, then
  lint, build and commit both package files. `npm audit` reports denial-of-service problems in
  its HTML and pattern parsers; it only processes this repository's files, so they don't matter
  here.
- Pushing a `v*` tag publishes to users: `release.yml` has Mozilla sign the add-on, then creates
  the GitHub release. Never tag or run `npm version` unless asked to release.
- The tag must equal the version in `manifest.json`; `npm version` keeps it in step with
  `package.json`. Mozilla accepts each version once, even if a later step fails.
- Don't create the release on GitHub's website: the workflow creates it and fails if it exists.
- **Never change `gecko.id` or `gecko.update_url`.** Installed copies would stop getting updates.
- The add-on is self-distributed (Mozilla's "unlisted" channel). Firefox finds updates through
  `updates.json`, which is attached to the latest release, so every release needs that file.
- `strict_min_version` is 142 because Firefox for Android supports
  `data_collection_permissions` only from then on; a lower value brings back a linter warning.
- `icons/icon.svg` contains an embedded content-credentials block. It is not corruption.

## Style

- Comments explain why, not what. Match the existing formatting (two spaces, double quotes).
- Interface text is plain English in sentence case. Build DOM with `textContent`, never
  `innerHTML`: channel names come from YouTube.
