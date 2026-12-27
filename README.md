# Subscriber Filter for YouTube

In an effort to fight slop with slop, this firefox extension hides videos that YouTube suggests when their channel
has fewer subscribers than you choose (5,000 by default). It needs no API key or
account, and its lookups go only to YouTube. MIT licensed.

This is an independent project, not affiliated with or endorsed by YouTube or Google.
It relies on an undocumented YouTube endpoint, which can change at any time and which
YouTube's terms may not permit. Use it at your own discretion.

## Install

Requires Firefox 142 or later.

Download the `.xpi` file from the [latest release](https://github.com/Dominik-Friedrich/youtube-subscriber-filter/releases/latest)
in Firefox and confirm the installation. Firefox then installs new versions automatically.

**To run it from source:** download this repository and unpack it. Open
`about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and pick
`manifest.json`. Firefox removes it on restart.

The toolbar button opens the settings.

## What gets hidden

- Videos on the homepage, in the recommendations next to a video, and among the suggestions
  the player shows when a video ends. This includes livestreams. Search, subscriptions and
  channel pages are untouched.
- Autoplay is cancelled when the next video is one that would be hidden. In playlists and mixes
  it isn't. The player's Next button can still lead to such a video.
- Each of these places can be switched off in the settings.
- A video is hidden when its channel is **below** the minimum, which can be up to 1,000,000. Unknown
  counts are shown (this can be changed).
- YouTube rounds counts down to three digits: "12.3K" is anything from 12,300 to 12,399.
  A video is hidden only if the whole range is below the minimum.
- Collaborations are hidden only if every channel on them is below the minimum. In the player,
  they are shown if YouTube's page doesn't say who all the channels are.
- Whitelisted channels are always shown, and so are collaborations with them. Add them in the
  settings by @handle, link or channel ID, or with one click in the list of cached channels.
  The whitelist stays until you remove a channel or uninstall the add-on: clearing the cache
  and restoring the defaults don't affect it.
- Shorts are filtered too, and can be excluded. Playlists, mixes, ads and posts are left alone,
  and so are the cards creators place over the end of their videos.
- YouTube loads more recommendations when many are hidden. After 60 lookups without
  scrolling, further ones are shown unfiltered until you scroll further down. The number can be
  changed in the settings.
- While a channel is being looked up, its card stays blank. Channels
  already in the cache are decided before the card is drawn.

## How it works

| File                        | Role                                                        |
|-----------------------------|-------------------------------------------------------------|
| `content.js`, `content.css` | Watch the page, decide and hide cards, perform requests     |
| `card-parser.js`            | Card or player link → video and channel IDs                 |
| `subscriber-service.js`     | YouTube requests and responses, count parsing, lookup queue |
| `cache.js`                  | Cache in `browser.storage.local`, keyed by channel ID       |
| `background.js`             | Connects the queue, the cache and all YouTube tabs          |
| `common.js`                 | Defaults, validation and the show/hide rule                 |
| `settings.*`                | Settings page                                               |

**Finding the channel.** Current cards often have no channel link, so the channel ID is read
from the card component's data. Channel links are the fallback, then YouTube's oEmbed endpoint.
Links in the player hold only a video ID, which is looked up in the sidebar and the page's data.

**Finding the count.** Channel HTML pages can't be used: without cookies, requests from the EU
fail, apparently because YouTube redirects them to its consent page. The extension asks the JSON
endpoint YouTube's own site uses (`/youtubei/v1/browse`), which works without cookies or a key.
It is undocumented and may change.

**When YouTube's answer isn't recognised**, for example after a format change, the video is shown,
even if videos with unknown counts are set to be hidden.

**When a lookup fails** (offline, server error), the video is shown and the failure is not
cached; it is looked up again about a minute later, up to ten times. If YouTube answers "too many requests",
or five requests in a row fail, all lookups stop for five minutes.

## Privacy

Stored locally: your settings, your whitelist, and for each channel looked up its ID, name, handle, count and
lookup time. Expired cache entries are deleted when the extension starts, and so
are the oldest ones beyond 5,000 channels. Video IDs are never stored.
Requests go to `www.youtube.com` only, with `credentials: "omit"`. They carry no cookies or
login, but YouTube still sees your IP address and browser type, and could recognise the add-on
from its request pattern or from the marks it leaves on hidden cards.

Firefox itself regularly checks this repository's releases on GitHub for new versions. You can
turn that off for the add-on in `about:addons`.

## Development

    npm ci --ignore-scripts    # once: installs Mozilla's web-ext for lint and build

    npm test        # unit tests, Node 22+
    npm run lint    # Mozilla's add-on linter
    npm run build   # zip in web-ext-artifacts/

All of this also runs on GitHub for every push and pull request.

The end-to-end test runs real Firefox against a local imitation of YouTube. It needs Python,
`selenium` (`pip install -r tests/e2e/requirements.txt`), `geckodriver`, `openssl` and permission to use port 443:

    FIREFOX=/path/to/firefox GECKODRIVER=/path/to/geckodriver python3 tests/e2e/test_firefox.py

### Releasing a new version

With all changes committed:

    npm version patch    # 1.0.0 -> 1.0.1; or: minor, major

This runs the tests, updates the version in `package.json` and `manifest.json`, commits, tags and
pushes. The tag starts `.github/workflows/release.yml`, which runs all checks, has Mozilla sign
the add-on and publishes it as a GitHub release together with the `updates.json` that Firefox checks.

It needs two repository secrets, `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`, from
<https://addons.mozilla.org/developers/addon/api/key/>. Mozilla accepts each version number only
once, so if a release fails after signing, release the next version instead. For a fork, change
`gecko.id` and `gecko.update_url` in `manifest.json`.

**If everything is shown again after a YouTube update:** open the settings page. Channels listed
as "Unknown" point to `parseChannelResponse` in `subscriber-service.js`. No channels listed at
all points to `parseCardData` in `card-parser.js`. If only the suggestions in the player are
affected, look at the selectors in `PLAYER_PARTS` in `content.js`.
