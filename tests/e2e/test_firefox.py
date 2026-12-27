"""End-to-end test in real Firefox. See README.md for how to run it."""
import os, sys, tempfile, time, zipfile
from pathlib import Path
from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
from fake_youtube import FakeYouTube, cid

ROOT = Path(__file__).resolve().parents[2]
UUID = "11111111-2222-4333-8444-555555555555"
work = tempfile.mkdtemp()
yt = FakeYouTube(443, work)

xpi = f"{work}/addon.xpi"
with zipfile.ZipFile(xpi, "w") as z:
    for f in [*ROOT.glob("*.js"), *ROOT.glob("*.css"), *ROOT.glob("*.html"), ROOT / "manifest.json", *ROOT.glob("icons/*")]:
        z.write(f, f.relative_to(ROOT))

options = Options()
options.add_argument("-headless")
options.accept_insecure_certs = True
if os.environ.get("FIREFOX"):
    options.binary_location = os.environ["FIREFOX"]
options.set_preference("network.dns.forceResolve", "127.0.0.1")
options.set_preference("network.proxy.type", 0)
options.set_preference("extensions.webextensions.uuids", '{"youtube-subscriber-filter@local.addon":"%s"}' % UUID)
driver = webdriver.Firefox(options=options, service=Service(
    os.environ.get("GECKODRIVER") or None,
    service_args=["--allow-system-access"],  # to open the add-on's settings page
))
js = driver.execute_script
failures = 0


def check(name, actual, expected=True):
    global failures
    failures += actual != expected
    print("ok  " if actual == expected else "FAIL", name, "" if actual == expected else f"\n     got {actual!r}\n     expected {expected!r}")


def wait(fn, timeout=8):
    end = time.time() + timeout
    while time.time() < end:
        if fn():
            return True
        time.sleep(0.05)
    return False


def hidden():
    return sorted(js("return [...document.querySelectorAll('ytd-rich-item-renderer')].filter(c=>getComputedStyle(c).display==='none').map(c=>c.id)"))


def settle():
    wait(lambda: js("return document.querySelectorAll('ytd-rich-item-renderer').length>10 && !document.querySelector('[data-ysf=pending]')"))


LOW = sorted(["low4990", "low12", "low300", "collabLow", "bare", "domOnly", "shortLow", "shortLow2"])
HOME, SETTINGS = "https://www.youtube.com/", f"moz-extension://{UUID}/settings.html"

try:
    print("Firefox", driver.capabilities["browserVersion"])
    driver.install_addon(xpi, temporary=True)
    driver.get(HOME)
    settle()
    check("hides exactly the channels below 5,000", hidden(), LOW)
    check("a fully hidden shelf disappears, a mixed one stays", js("return ['shelfLow','shelfMixed'].map(i=>getComputedStyle(document.getElementById(i)).display)"), ["none", "inline"])
    check("one request per channel, video and handle", sorted(len([1 for r in yt.log if k in r["path"]]) for k in ("browse", "resolve", "oembed")), [2, 3, 6])
    check("at most three requests at once", yt.peak <= 3)
    check("requests carry no cookies", {r["cookie"] for r in yt.log}, {None})
    check("requests are same-origin", {r["origin"] for r in yt.log if "youtubei" in r["path"]}, {"https://www.youtube.com"})

    before = len(yt.log)
    driver.get(HOME)
    settle()
    check("after a reload the result is the same", hidden(), LOW)
    check("cached channels cause no channel requests", [r for r in yt.log[before:] if "oembed" not in r["path"]], [])
    check("cached low channels are never drawn", js("return ['low4990','low12','low300','collabLow','domOnly'].filter(i=>painted[i])"), [])

    js("add('later', video('vid00000010', 7))")
    check("videos loaded while scrolling are filtered", wait(lambda: "later" in hidden()))
    js("fill(document.getElementById('later'), video('vid00000011', 5))")
    check("a reused card is judged by its new video", wait(lambda: "later" not in hidden()))
    js("fill(document.getElementById('later'), video('vid00000010', 7))")
    check("...and back again", wait(lambda: "later" in hidden()))

    js("go('/@somechannel')")
    check("nothing is hidden away from the homepage", wait(lambda: hidden() == []))
    js("add('elsewhere', video('vid00000012', 4))")
    time.sleep(0.3)
    check("cards on other pages are ignored", hidden(), [])
    js("document.getElementById('elsewhere').remove(); go('/')")
    check("filtering resumes on return", wait(lambda: hidden() == sorted(LOW + ["later"])))

    before = len(yt.log)
    js("""document.body.insertAdjacentHTML('beforeend', '<ytd-browse page-subtype=channels id=visited></ytd-browse>');
          add('leftover', lock('bareLow0002'), null, document.getElementById('visited'))""")
    time.sleep(0.5)
    check("cards left over from another page are not looked up", (len(yt.log) - before, "leftover" in hidden()), (0, False))
    js("document.getElementById('visited').setAttribute('page-subtype', 'home')")
    check("...but are once their page is the homepage", wait(lambda: "leftover" in hidden()))
    js("document.getElementById('visited').remove()")

    yt.delay = 4
    js("add('slow', video('vid00000013', 8))")
    time.sleep(0.5)
    state = "return getComputedStyle(document.getElementById('slow')).visibility"
    check("a card being looked up is held back", js(state), "hidden")
    check("...but not for long", wait(lambda: js(state) == "visible", 3.5))
    check("...and is hidden once the answer arrives", wait(lambda: "slow" in hidden()))
    yt.delay = 0.05

    # Settings page
    page = driver.current_window_handle
    with driver.context("chrome"):
        js("window.gBrowser.selectedTab = window.gBrowser.addTrustedTab(arguments[0])", SETTINGS)
    wait(lambda: len(driver.window_handles) > 1)
    driver.switch_to.window(next(h for h in driver.window_handles if h != page))
    wait(lambda: js("return document.querySelectorAll('#rows tr').length") > 0)
    check("lists the cached channels", js("return document.querySelectorAll('#rows tr').length"), 8)
    row = "[...document.querySelectorAll('#rows tr')].find(r=>r.cells[0].textContent===%r)"
    check("shows count and result", js(f"return [...{row % 'Channel 1'}.cells].slice(1,3).map(c=>c.textContent)"), ["4,990", "Hidden"])
    check("shows an unknown count as such", js(f"return [...{row % 'Channel 3'}.cells].slice(1,3).map(c=>c.textContent)"), ["Unknown", "Shown"])
    check("no access warning", js("return document.getElementById('permission').hidden"))
    driver.set_window_size(900, 1300)
    driver.save_full_page_screenshot(os.environ.get("SHOT", f"{work}/settings.png"))

    yt.counts[1] = "6K subscribers"
    js(f"[...{row % 'Channel 1'}.querySelectorAll('button')].find(b=>b.textContent==='Refresh').click()")
    check("refreshing a channel updates it", wait(lambda: js(f"return {row % 'Channel 1'}.cells[1].textContent") == "6,000"))

    def set_field(name, value):
        js("const e=document.forms[0].elements[arguments[0]]; if(e.type==='checkbox')e.checked=arguments[1]; else e.value=arguments[1]; e.dispatchEvent(new Event('change',{bubbles:true}))", name, value)
        time.sleep(0.4)

    def on_page(expected):
        driver.switch_to.window(page)
        ok = wait(lambda: hidden() == sorted(expected), 4)
        got = hidden()
        driver.switch_to.window(next(h for h in driver.window_handles if h != page))
        return ok or got

    driver.switch_to.window(page)
    check("...and the open homepage", wait(lambda: "low4990" not in hidden()))
    driver.switch_to.window(next(h for h in driver.window_handles if h != page))

    stored = "return browser.storage.local.get('settings').then(s => [s.settings.cacheHours, s.settings.cacheUnit])"
    field = "const f=document.forms[0].elements; return [f.cacheHours.value, f.cacheUnit.value, f.cacheHours.max]"
    set_field("cacheHours", 3)
    set_field("cacheUnit", "days")
    check("3 days is stored as 72 hours", js(stored), [72, "days"])
    set_field("cacheUnit", "weeks")
    check("changing the unit keeps the number", js(stored), [504, "weeks"])
    set_field("cacheHours", 60)
    check("more than a year is refused", js(stored), [504, "weeks"])
    set_field("cacheHours", 2)
    driver.refresh()
    wait(lambda: js("return document.querySelectorAll('#rows tr').length") > 0)
    check("number and unit are still there after reopening", js(field), ["2", "weeks", "52"])

    set_field("minSubscribers", 100)
    check("a new threshold applies to open tabs", on_page(["low12", "bare", "domOnly", "shortLow", "shortLow2", "slow"]))
    set_field("includeShorts", False)
    check("Shorts can be left alone", on_page(["low12", "bare", "domOnly", "slow"]))
    js("document.getElementById('pause').click()")
    check("pausing shows everything", on_page([]))
    js("document.getElementById('pause').click()")
    check("resuming filters again", on_page(["low12", "bare", "domOnly", "slow"]))
    set_field("enabled", False)
    check("turning filtering off shows everything", on_page([]))
    set_field("enabled", True)

    # Whitelist. Threshold is still 100 and Shorts are off.
    names = "return [...document.querySelectorAll('#allow-list a')].map(a=>a.textContent)"

    def add(text):
        js("document.getElementById('allow-input').value=arguments[0]; document.getElementById('allow-form').requestSubmit()", text)
        wait(lambda: not js("return document.getElementById('allow-add').disabled"))
        return js("return document.getElementById('allow-message').textContent")

    driver.switch_to.window(page)
    js("go('/@somechannel')")
    driver.switch_to.window(next(h for h in driver.window_handles if h != page))
    set_field("minSubscribers", 5000)
    driver.switch_to.window(page)
    js("go('/')")
    driver.switch_to.window(next(h for h in driver.window_handles if h != page))
    check("settings changed on another page apply on return", on_page(["low12", "low300", "collabLow", "bare", "domOnly", "later", "slow"]))
    js(f"const b=[...{row % 'Channel 6'}.querySelectorAll('button')].find(b=>b.textContent==='Whitelist'); b.focus(); b.click()")
    check("a cached channel can be whitelisted", wait(lambda: js(names) == ["Channel 6"]))
    check("...keeping the keyboard focus in that row", wait(lambda: js("return document.activeElement.dataset.key") == "Refresh:" + cid(6)))
    check("...its result says so", js(f"return {row % 'Channel 6'}.cells[2].textContent"), "Whitelisted")
    check("...and its videos and collaborations appear", on_page(["low12", "bare", "domOnly", "later", "slow"]))
    check("a handle can be added by hand", add("@Low"), "Added Channel 4.")
    check("...covering cards known by ID, handle or video", on_page(["later", "slow"]))
    check("adding it again changes nothing", add(f"https://www.youtube.com/channel/{cid(4)}"), "Channel 4 is already on the whitelist.")
    check("an unknown handle is refused", add("@nobody"), "YouTube has no channel with that name or ID.")
    check("other text is refused", add("Some name"), "Enter an @handle, a channel link or a channel ID.")
    driver.save_full_page_screenshot(os.environ.get("SHOT2", f"{work}/whitelist.png"))
    js("document.querySelector('#allow-list button').click()")
    check("removing filters it again", wait(lambda: js(names) == ["Channel 6"]) and on_page(["low12", "bare", "domOnly", "later", "slow"]))

    js("document.getElementById('defaults').click()")
    time.sleep(0.4)
    js("document.getElementById('clear').click()")
    check("defaults restore 24 hours", js(field)[:2], ["24", "hours"])
    check("clearing empties the cache", wait(lambda: js("return document.querySelectorAll('#rows tr').length") == 0))
    check("...and keeps the whitelist", js(names), ["Channel 6"])
    before = len(yt.log)
    driver.switch_to.window(page)
    driver.get(HOME)
    settle()
    check("a whitelisted channel is shown after a reload", "low300" not in hidden())
    check("...without being looked up", sum("browse" in r["path"] for r in yt.log[before:]), 5)
    driver.switch_to.window(next(h for h in driver.window_handles if h != page))
    check("...and keeps the settings", js("return document.forms[0].elements.minSubscribers.value"), "5000")

    # Watch page
    def shown_ids(selector):
        return js("return [...document.querySelectorAll(arguments[0])].filter(e=>e.getClientRects().length&&getComputedStyle(e).visibility==='visible').map(e=>e.id)", selector)

    def tiles():
        return [i.removeprefix("tile-") for i in shown_ids(".ytp-modern-videowall-still")]

    def on_watch(script):
        driver.switch_to.window(page)
        return js(script)

    def to_settings():
        driver.switch_to.window(next(h for h in driver.window_handles if h != page))

    side = "ytd-watch-next-secondary-results-renderer yt-lockup-view-model"
    high = [f"vid0000010{i}" for i in range(5)]
    on_watch(f"""go('/watch?v=aaaaaaaaaaa');
        fetched = 99;
        watch([['vid00000100',5],['vid00000004',4],['collabTile1',null],['{high[1]}',5],['bareLow0003'],['{high[2]}',2],['{high[3]}',5]], ['vid00000004',4]);
        side('sideHigh', sideVideo('vid00000100',5)); side('sideLow', sideVideo('vid00000004',4)); side('sideUnknown', sideVideo('vid00000003',3));
        side('sideMixed', collab('vid00000007',4,5).content.lockupViewModel); side('collabLowSide', collab('collabTile1',4,11).content.lockupViewModel);
        side('sideShort', lock('shortLow002',{{decoratedAvatarViewModel:tap(cid(4))}},'SHORT').content.lockupViewModel);
        side('sidePlaylist', lock('PL2',{{decoratedAvatarViewModel:tap(cid(4))}},'PLAYLIST').content.lockupViewModel)""")
    check("the sidebar is filtered like the homepage", wait(lambda: shown_ids(side) == ["sideHigh", "sideUnknown", "sideMixed", "sidePlaylist"]) or shown_ids(side))
    wait(lambda: js("return !document.querySelector(arguments[0] + '[data-ysf=pending]')", side))
    before = len(yt.log)
    time.sleep(1.5)
    js("endVideo()")
    check("autoplay of a hidden video is cancelled, once", wait(lambda: js("return window.cancelled") == 1) and not time.sleep(0.5) and js("return window.cancelled"), 1)
    check("after the video, the next allowed suggestions move up", tiles(), ["vid00000100", high[1], high[2]])
    check("...and only the one missing from the page's data is looked up", [r["path"][:7] for r in yt.log[before:]], ["/oembed"])

    js(f"watch([['vid00000004',4],['PLtile00001',4,true],['bareLow0001',null]], ['{high[1]}',5])")
    time.sleep(1.3)
    js("endVideo(); setTimeout(tick, 200)")
    time.sleep(0.6)
    check("autoplay of an allowed video goes on", js("return window.cancelled"), 0)
    js("document.querySelector('.html5-video-player').classList.add('ytp-fullscreen-grid-active')")
    check("playlists and collaborations with unknown members are shown", tiles(), ["PLtile00001", "bareLow0001"])

    js("watch([['vid00000004',4],['bareLow0002']], ['vid00000004',4])")
    time.sleep(1.3)
    js("go('/watch?v=aaaaaaaaaaa&list=PL1'); endVideo(); setTimeout(tick, 200)")
    time.sleep(0.6)
    check("autoplay in a playlist goes on", js("return window.cancelled"), 0)
    js("document.querySelector('.html5-video-player').classList.add('ytp-fullscreen-grid-active')")
    check("a grid with nothing left disappears", js("return getComputedStyle(document.querySelector('.ytp-fullscreen-grid')).display"), "none")
    js("go('/watch?v=bbbbbbbbbbb')")

    js("go('/live/ddddddddddd'); watch([['vid00000004',4],['vid00000100',5]], ['vid00000004',4]); side('sideLow', sideVideo('vid00000004',4)); side('sideHigh', sideVideo('vid00000100',5))")
    check("the sidebar of a livestream is filtered", wait(lambda: shown_ids(side) == ["sideHigh"]))
    time.sleep(1.3)
    js("endVideo()")
    check("...and so are autoplay and the suggestions after it", wait(lambda: js("return window.cancelled") == 1 and tiles() == ["vid00000100"]))
    js("go('/watch?v=bbbbbbbbbbb'); watch([['vid00000004',4],['bareLow0002']], ['vid00000004',4])")

    to_settings()
    set_field("stopAutoplay", False)
    set_field("filterEndScreen", False)
    on_watch("endVideo(); setTimeout(tick, 200)")
    time.sleep(0.6)
    check("autoplay can be left alone", js("return window.cancelled"), 0)
    js("document.querySelector('.html5-video-player').classList.add('ytp-fullscreen-grid-active')")
    check("suggestions after a video can be left alone", tiles(), ["vid00000004", "bareLow0002"])
    js("side('sideLow', sideVideo('vid00000004',4))")
    check("...while the sidebar is still filtered", wait(lambda: shown_ids(side) == []))
    to_settings()
    set_field("filterSidebar", False)
    on_watch("0")
    check("the sidebar can be left alone", wait(lambda: shown_ids(side) == ["sideLow"]))
    js("go('/')")
    check("going back to the homepage filters it", wait(lambda: hidden() == sorted(set(LOW) - {"low300", "collabLow", "low4990"})) or hidden())
    to_settings()
    set_field("filterHome", False)
    check("the homepage can be left alone", on_page([]))
    js("document.getElementById('defaults').click()")
    time.sleep(0.4)
    check("defaults filter everywhere", js("return ['filterHome','filterSidebar','filterEndScreen','stopAutoplay'].map(n=>document.forms[0].elements[n].checked)"), [True] * 4)

    before = len(yt.log)
    on_watch("go('/watch?v=ccccccccccc'); watch([], ['vid00000004',4]); fetched=0; window.loader=setInterval(moreWhenVisible, 100)")
    time.sleep(4)
    loaded = js("return document.querySelectorAll(arguments[0]).length", side)
    asked = len(yt.log) - before
    check("hiding everything doesn't load the sidebar forever", (loaded < 160, 40 <= asked <= 62), (True, True))
    check("...the rest is shown", len(shown_ids(side)) > 0)
    before = len(yt.log)
    to_settings()
    set_field("sidebarLookups", 70)
    check("a higher limit applies to open tabs", wait(lambda: 5 <= len(yt.log) - before) and not time.sleep(1) and len(yt.log) - before <= 12)
    js("document.querySelector('.tip').focus()")
    check("the limit is explained in a tooltip", js("return getComputedStyle(document.getElementById('sidebarLookups-tip')).display"), "block")
    driver.save_full_page_screenshot(os.environ.get("SHOT3", f"{work}/tooltip.png"))
    on_watch("0")
    js("clearInterval(window.loader); window.dispatchEvent(new Event('scroll'))")
    time.sleep(0.5)
    check("...not even when the page moves by itself", len(shown_ids(side)) > 0)
    js("window.scrollTo(0, 50)")
    check("...until someone scrolls down", wait(lambda: shown_ids(side) == []))
    js("go('/')")
    to_settings()

    # Things going wrong
    def homepage(script):
        settings_tab = driver.current_window_handle
        driver.switch_to.window(page)
        result = js(script)
        driver.switch_to.window(settings_tab)
        return result

    def browses():
        return sum("browse" in r["path"] for r in yt.log)

    def shown(name):
        return homepage(f"return getComputedStyle(document.getElementById('{name}')).display") != "none"

    set_field("unknownPolicy", "hide")
    check("a hidden count can be hidden", wait(lambda: not shown("unknown")))
    yt.mode = "new-format"
    homepage("add('odd', video('vid00000031', 7))")
    time.sleep(1.5)
    check("...but an unrecognised answer is shown", shown("odd"))
    yt.mode = "normal"
    set_field("unknownPolicy", "allow")

    js("window.asked=[]; browser.runtime.onMessage.addListener(m=>{ if(m.type==='ysf:lookup') window.asked.push(m.ref.id) })")
    js("document.getElementById('pause').click()")
    time.sleep(0.4)
    homepage("add('paused', video('vid00000032', 8)); add('failed', video('vid00000033', 6))")
    js("browser.storage.local.remove(['ch:' + arguments[0], 'allow:' + arguments[1]])", cid(8), cid(6))
    yt.mode = "broken"
    js("document.getElementById('pause').click()")
    time.sleep(4)
    check("resuming asks once per card", js("return window.asked.filter(i=>i===arguments[0]).length", cid(8)), 1)
    check("a failed lookup shows the video", shown("paused"))
    yt.mode = "normal"
    check("...and is retried about a minute later", wait(lambda: not shown("paused"), 85))

    yt.mode = "rate-limited"
    yt.counts[9] = yt.counts[10] = "5 subscribers"
    homepage("add('limited', video('vid00000034', 9))")
    time.sleep(1)
    before = browses()
    with driver.context("chrome"):
        driver.execute_async_script(
            "WebExtensionPolicy.getByID(arguments[0]).extension.terminateBackground().then(arguments[1])",
            "youtube-subscriber-filter@local.addon")
    yt.mode = "normal"
    homepage("add('limited2', video('vid00000035', 10))")
    time.sleep(2)
    check("the rate-limit pause survives the background script being unloaded", browses() - before, 0)
finally:
    driver.quit()
print("FAILED:" if failures else "All passed", failures or "")
sys.exit(bool(failures))
