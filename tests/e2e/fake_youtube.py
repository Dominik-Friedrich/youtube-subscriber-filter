"""A local stand-in for www.youtube.com, using the data shapes in ../builders.js."""
import json, ssl, subprocess, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse


def cid(n):
    return "UC" + str(n).zfill(22)


# channel number -> text on the channel page (None: count not shown)
COUNTS = {1: "4.99K subscribers", 2: "5K subscribers", 3: None, 4: "12 subscribers",
          5: "2.6M subscribers", 6: "300 subscribers", 7: "900 subscribers", 8: "50 subscribers"}
VIDEO_OWNER = {"bareLow0001": "/@low", "bareLow0002": "/@low", "bareLow0003": "/@low", "shortLow001": "/@low", "shortHigh01": "/@high"}
HANDLES = {"/@low": 4, "/@high": 5}

PAGE = r"""<!doctype html><meta charset=utf-8><title>Fake</title>
<style>ytd-rich-item-renderer{display:block;height:20px}</style><body><script>
var cid=n=>'UC'+String(n).padStart(22,'0');
var tap=id=>({rendererContext:{commandContext:{onTap:{innertubeCommand:{browseEndpoint:{browseId:id}}}}}});
var lock=(v,image,type='VIDEO')=>({content:{lockupViewModel:{contentId:v,contentType:'LOCKUP_CONTENT_TYPE_'+type,metadata:{lockupMetadataViewModel:{image}}}}});
var video=(v,n)=>lock(v,{decoratedAvatarViewModel:tap(cid(n))});
var collab=(v,...ns)=>lock(v,{avatarStackViewModel:{rendererContext:{commandContext:{onTap:{innertubeCommand:{showDialogCommand:{panelLoadingStrategy:{inlineContent:{dialogViewModel:{customContent:{listViewModel:{listItems:ns.map(n=>({listItemViewModel:tap(cid(n))}))}}}}}}}}}}}});
var short=v=>({content:{shortsLockupViewModel:{onTap:{innertubeCommand:{reelWatchEndpoint:{videoId:v}}}}}});
var painted={};
function frame(){for(const c of document.querySelectorAll('ytd-rich-item-renderer')){const s=getComputedStyle(c);if(s.display!=='none'&&s.visibility!=='hidden')painted[c.id]=1}requestAnimationFrame(frame)}
requestAnimationFrame(frame);
function fill(c,d,html){c.rawProps={data:()=>d};c.innerHTML=html||'<yt-lockup-view-model><a href="/watch?v='+(d?.content?.lockupViewModel?.contentId||'x')+'">'+c.id+'</a></yt-lockup-view-model>'}
function add(id,d,html,where){const c=document.createElement('ytd-rich-item-renderer');c.id=id;fill(c,d,html);(where||document.querySelector('ytd-rich-grid-renderer>#contents')).append(c)}
function home(){document.body.insertAdjacentHTML('beforeend','<ytd-browse page-subtype=home><ytd-rich-grid-renderer><div id=contents></div></ytd-rich-grid-renderer></ytd-browse>');
 add('low4990',video('vid00000001',1));add('high5000',video('vid00000002',2));add('unknown',video('vid00000003',3));add('low12',video('vid00000004',4));add('big',video('vid00000005',5));add('low300',video('vid00000006',6));
 add('collabMixed',collab('vid00000007',4,5));add('collabLow',collab('vid00000008',4,6));add('bare',lock('bareLow0001'));
 add('playlist',lock('PL1',{decoratedAvatarViewModel:tap(cid(4))},'PLAYLIST'));add('ad',{content:{adSlotRenderer:{}}},'<ytd-ad-slot-renderer><a href="/watch?v=vid00000004">ad</a></ytd-ad-slot-renderer>');
 add('domOnly',null,'<a href="/watch?v=vid00000009">t</a><a href="/@low">Low</a>');
 const g=document.querySelector('ytd-rich-grid-renderer>#contents');
 g.insertAdjacentHTML('beforeend','<ytd-rich-section-renderer id=shelfMixed><h2>Shorts</h2><div></div></ytd-rich-section-renderer><ytd-rich-section-renderer id=shelfLow><h2>Shorts</h2><div></div></ytd-rich-section-renderer>');
 add('shortLow',short('shortLow001'),'<a href="/shorts/shortLow001">s</a>',document.querySelector('#shelfMixed div'));
 add('shortHigh',short('shortHigh01'),'<a href="/shorts/shortHigh01">s</a>',document.querySelector('#shelfMixed div'));
 add('shortLow2',short('shortLow001'),'<a href="/shorts/shortLow001">s</a>',document.querySelector('#shelfLow div'));}
function go(p){document.dispatchEvent(new CustomEvent('yt-navigate-start',{bubbles:true}));history.pushState({},'',p);document.dispatchEvent(new CustomEvent('yt-navigate-finish',{bubbles:true}))}
if(location.pathname==='/')setTimeout(home,150);
// Watch page. The player's links are made of [video ID, channel number, null if named without its ID, none if the page doesn't mention it].
var fetched=0,sideId=0,byline=n=>({runs:[{text:'x',navigationEndpoint:n?{browseEndpoint:{browseId:cid(n)}}:undefined}]});
function side(id,d){const c=document.createElement('yt-lockup-view-model');c.id=id;c.rawProps={data:()=>d};c.innerHTML='<a href="/watch?v='+d.contentId+'">'+id+'</a>';document.querySelector('#side').append(c)}
var sideVideo=(v,n)=>video(v,n).content.lockupViewModel;
function moreWhenVisible(){const m=document.querySelector('#more');if(!m||fetched>=8)return;if(m.getBoundingClientRect().top<innerHeight){fetched++;for(let i=0;i<20;i++){const n=100+sideId++;side('auto'+n,sideVideo('auto'+String(n).padStart(7,'0'),n))}}}
function watch(tiles,next){document.querySelector('ytd-watch-flexy')?.remove();
 document.body.insertAdjacentHTML('beforeend',`<ytd-watch-flexy style="display:block"><style>
 yt-lockup-view-model{display:block;height:60px}.ytp-fullscreen-grid,.ytp-modern-videowall-still{display:none}
 .ytp-fullscreen-grid-active .ytp-fullscreen-grid{display:block}.ytp-fullscreen-grid-active .ytp-modern-videowall-still:nth-child(-n+3){display:flex}</style>
 <div class="html5-video-player"><video></video><div class="ytp-fullscreen-grid"><div class="ytp-fullscreen-grid-stills-container"></div></div>
 <div class="ytp-autonav-endscreen-countdown-overlay" style="display:none"><span id=number>8</span><a class="ytp-autonav-endscreen-link-container">next</a><button class="ytp-autonav-endscreen-upnext-cancel-button">Cancel</button></div></div>
 <ytd-watch-next-secondary-results-renderer><div id=side></div><div id=more>more</div></ytd-watch-next-secondary-results-renderer></ytd-watch-flexy>`);
 const p=document.querySelector('.html5-video-player');
 document.querySelector('ytd-watch-flexy').data={playerOverlays:{playerOverlayRenderer:{endScreen:{watchNextEndScreenRenderer:{results:tiles.filter(t=>t[1]!==undefined).map(([v,n])=>({endScreenVideoRenderer:{videoId:v,shortBylineText:byline(n)}}))}},autoplay:{playerOverlayAutoplayRenderer:{videoId:next[0],byline:byline(next[1])}}}}};
 for(const [v,n,list] of tiles){const a=document.createElement('a');a.className='ytp-modern-videowall-still';a.id='tile-'+v;a.dataset.isList=!!list;a.href='https://www.youtube.com/watch?v='+v;a.textContent=v;p.querySelector('.ytp-fullscreen-grid-stills-container').append(a)}
 p.querySelector('.ytp-autonav-endscreen-link-container').href='https://www.youtube.com/watch?v='+next[0];
 p.querySelector('button').onclick=()=>{window.cancelled=(window.cancelled||0)+1;p.querySelector('.ytp-autonav-endscreen-countdown-overlay').style.display='none';p.classList.add('ytp-fullscreen-grid-active')};}
function endVideo(){const p=document.querySelector('.html5-video-player');window.cancelled=0;p.classList.remove('ytp-fullscreen-grid-active');p.classList.add('ended-mode');p.querySelector('video').dispatchEvent(new Event('ended'));setTimeout(()=>{p.querySelector('.ytp-autonav-endscreen-countdown-overlay').style.display=''},50)}
function tick(){document.querySelector('#number').textContent--}
</script>"""


class FakeYouTube:
    def __init__(self, port, workdir):
        self.log, self.active, self.peak, self.delay = [], 0, 0, 0.05
        self.mode = "normal"  # or "new-format", "broken", "rate-limited"
        self.counts, self.lock = dict(COUNTS), threading.Lock()
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def reply(self, status, body, kind="application/json"):
                data = (body if isinstance(body, str) else json.dumps(body)).encode()
                self.send_response(status)
                self.send_header("Content-Type", kind)
                self.send_header("Set-Cookie", "SID=secret; Path=/; Secure")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                url = urlparse(self.path)
                if url.path != "/oembed":
                    return self.reply(200, PAGE, "text/html")
                with fake.tracked(self):
                    video = parse_qs(parse_qs(url.query)["url"][0].split("?")[1])["v"][0]
                    owner = VIDEO_OWNER.get(video)
                    self.reply(200 if owner else 404, {"author_url": "https://www.youtube.com" + (owner or "")})

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                with fake.tracked(self):
                    if "resolve_url" in self.path:
                        n = HANDLES.get(urlparse(body["url"]).path)
                        if n is None:
                            return self.reply(404, {"error": {"code": 404}})
                        return self.reply(200, {"endpoint": {"browseEndpoint": {"browseId": cid(n)}}})
                    n = int(body["browseId"][2:])
                    text = fake.counts.get(n, "3 subscribers")
                    if fake.mode == "new-format":
                        return self.reply(200, {"header": {"somethingNew": {}}})
                    if fake.mode == "broken":
                        return self.reply(500, {})
                    if fake.mode == "rate-limited":
                        return self.reply(429, {})
                    parts = [{"text": {"content": "9 videos"}}]
                    if text:
                        parts.insert(0, {"text": {"content": text}})
                    self.reply(200, {
                        "metadata": {"channelMetadataRenderer": {"externalId": cid(n), "title": f"Channel {n}"}},
                        "header": {"pageHeaderRenderer": {"content": {"pageHeaderViewModel": {"metadata": {
                            "contentMetadataViewModel": {"metadataRows": [{"metadataParts": parts}]}}}}}}})

        self.server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
        cert, key = f"{workdir}/cert.pem", f"{workdir}/key.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
                        "-subj", "/CN=www.youtube.com", "-addext", "subjectAltName=DNS:www.youtube.com",
                        "-keyout", key, "-out", cert], check=True, capture_output=True)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert, key)
        self.server.socket = context.wrap_socket(self.server.socket, server_side=True)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tracked(self, handler):
        fake = self

        class Tracker:
            def __enter__(self):
                with fake.lock:
                    fake.active += 1
                    fake.peak = max(fake.peak, fake.active)
                    fake.log.append({"path": handler.path, "origin": handler.headers.get("Origin"),
                                     "cookie": handler.headers.get("Cookie")})
                time.sleep(fake.delay)

            def __exit__(self, *_):
                with fake.lock:
                    fake.active -= 1

        return Tracker()
