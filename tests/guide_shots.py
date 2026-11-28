"""Chụp ảnh cho trang Hướng dẫn trong tiện ích (extension/src/guide.html), bằng Chromium thật.

python tests/guide_shots.py <thư mục làm việc> [thư mục ảnh, mặc định extension/guide]

Dùng video và bài viết mẫu tự viết (không dùng nội dung có bản quyền), máy chủ AI giả trả bản dịch soạn sẵn,
nên không tốn tiền và ảnh luôn giống nhau. Chạy lại mỗi khi giao diện đổi.
"""
import json, re, shutil, subprocess, sys, tempfile, threading, time, glob, os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
WORK = Path(sys.argv[1]); WORK.mkdir(parents=True, exist_ok=True)
SHOTS = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT / "extension" / "guide"
SHOTS.mkdir(parents=True, exist_ok=True)
PORT = 8798
NL = chr(10)

# ---------------- Nội dung mẫu (tự viết) ----------------
SENTS = [
    ("Today I want to share three habits that helped me learn faster.", "Hôm nay tôi muốn chia sẻ ba thói quen đã giúp tôi học nhanh hơn."),
    ("The first habit is to focus on one topic at a time.", "Thói quen đầu tiên là tập trung vào một chủ đề mỗi lần."),
    ("When you switch topics too often, your brain never builds deep understanding.", "Khi bạn đổi chủ đề quá thường xuyên, bộ não không bao giờ hiểu được sâu."),
    ("The second habit is to explain what you learned in your own words.", "Thói quen thứ hai là giải thích lại điều vừa học bằng lời của chính mình."),
    ("If you cannot explain it simply, you probably do not understand it yet.", "Nếu chưa giải thích được một cách đơn giản, có lẽ bạn chưa thật sự hiểu."),
    ("The third habit is to review your notes the next day.", "Thói quen thứ ba là xem lại ghi chú vào ngày hôm sau."),
    ("A short review takes five minutes, but it doubles what you remember.", "Xem lại nhanh chỉ mất năm phút, nhưng giúp bạn nhớ gấp đôi."),
    ("Try these habits for one week and see what changes.", "Hãy thử những thói quen này trong một tuần và xem điều gì thay đổi."),
]
PARAS = [
    ("Learning in Public", "Học công khai"),
    ("Learning in public means sharing what you learn while you are still learning it. You write short notes, publish small projects, and ask questions openly.",
     "Học công khai nghĩa là chia sẻ điều bạn học ngay khi bạn vẫn đang học. Bạn viết ghi chú ngắn, đăng dự án nhỏ và đặt câu hỏi một cách cởi mở."),
    ("Most people wait until they feel like experts. The problem is that this feeling rarely arrives, so they never share anything at all.",
     "Phần lớn mọi người chờ tới khi thấy mình là chuyên gia. Vấn đề là cảm giác đó hiếm khi đến, nên họ chẳng bao giờ chia sẻ điều gì."),
    ("When you share early, other people correct your mistakes and point you to better resources. Your progress becomes faster because feedback arrives sooner.",
     "Khi bạn chia sẻ sớm, người khác sẽ sửa lỗi cho bạn và chỉ cho bạn tài liệu tốt hơn. Bạn tiến bộ nhanh hơn vì nhận góp ý sớm hơn."),
    ("Start small. Write one paragraph about something you learned today and post it where others can see it.",
     "Hãy bắt đầu từ việc nhỏ. Viết một đoạn về điều bạn học hôm nay và đăng ở nơi người khác đọc được."),
]
SEL_EN = "When you share early, other people correct your mistakes and point you to better resources."
SEL_VI = "Khi bạn chia sẻ sớm, người khác sẽ sửa lỗi cho bạn và chỉ cho bạn những tài liệu tốt hơn."
norm = lambda s: re.sub(r"[^a-z0-9 ]", "", s.lower()).split()
def lookup(src, pairs):
    w = set(norm(src))
    best = max(pairs, key=lambda p: len(w & set(norm(p[0]))) / (len(w | set(norm(p[0]))) or 1))
    return best[1]

# Phụ đề kiểu json3 của YouTube (tự động, từng chữ có mốc), mỗi câu cách nhau một khoảng nghỉ
events, t = [{"tStartMs": 0, "dDurationMs": 60000, "id": 1, "wpWinPosId": 1, "wsWinStyleId": 1}], 1000
for en, _ in SENTS:
    words = en.split(" ")
    dur = 350 * len(words)
    events.append({"tStartMs": t, "dDurationMs": dur, "wWinId": 1, "segs": [{"utf8": (" " if i else "") + w, "tOffsetMs": i * 350} for i, w in enumerate(words)]})
    t += dur + 900
JSON3 = json.dumps({"wireMagic": "pb3", "pens": [{}], "wsWinStyles": [{}], "wpWinPositions": [{}], "events": events})
MP4 = WORK / "demo.mp4"
if not MP4.exists():
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "gradients=s=1280x720:c0=0x1d3557:c1=0x457b9d:c2=0x2a9d8f:nb_colors=3:speed=0.004:d=60",
                    "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo", "-t", "60", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(MP4)], check=True)

# ---------------- Máy chủ AI giả ----------------
class Mock(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*"); self.send_header("Access-Control-Allow-Headers", "*"); self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()
    def do_GET(self):
        body = json.dumps({"data": [{"id": "models/gemini-flash-lite-latest"}]}).encode()
        self.send_response(200); self._cors(); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(body)
    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0)); req = json.loads(self.rfile.read(n) or b"{}")
        sysm = req["messages"][0]["content"]; user = req["messages"][-1]["content"]
        if "chuẩn bị dịch phụ đề" in sysm:
            content = json.dumps({"chu_de": "thói quen học tập", "nguoi_noi": "người chia sẻ kinh nghiệm học", "xung_ho": "tôi - bạn", "thuat_ngu": []}, ensure_ascii=False)
        elif "Bạn dịch phụ đề video" in sysm or "Dịch các đoạn văn" in sysm:
            pairs = SENTS if "Bạn dịch phụ đề video" in sysm else PARAS
            content = json.dumps([{"id": o["id"], "vi": lookup(o["src"], pairs)} for o in json.loads(user)], ensure_ascii=False)
        elif "bôi đen" in sysm:
            time.sleep(0.3); content = SEL_VI
        elif "trợ lý học tập" in sysm:
            content = "Video nêu ba thói quen: tập trung vào một chủ đề mỗi lần [0:05], giải thích lại bằng lời của mình [0:15] và xem lại ghi chú vào hôm sau [0:27]."
        else:
            content = "OK"
        self.send_response(200); self._cors(); self.send_header("Content-Type", "text/event-stream"); self.end_headers()
        self.wfile.write(("data: " + json.dumps({"model": req.get("model"), "choices": [{"delta": {"content": content}}]}, ensure_ascii=False) + NL + NL).encode())
        self.wfile.write(("data: " + json.dumps({"choices": [{"delta": {}, "finish_reason": "stop"}]}) + NL + NL + "data: [DONE]" + NL + NL).encode())

srv = ThreadingHTTPServer(("127.0.0.1", PORT), Mock)
threading.Thread(target=srv.serve_forever, daemon=True).start()

tmp = Path(tempfile.mkdtemp(prefix="philo-guide-", dir=str(WORK)))
ext = tmp / "ext"
shutil.copytree(ROOT / "extension", ext)
man = json.loads((ext / "manifest.json").read_text(encoding="utf-8"))
man["host_permissions"] += ["<all_urls>", "http://127.0.0.1/*"]
(ext / "manifest.json").write_text(json.dumps(man, indent=1), encoding="utf-8")

WATCH = "https://www.youtube.com/watch?v=DEMO00001"
PLAYER = """<!doctype html><html><head><meta charset="utf-8"><title>3 thói quen học nhanh hơn - YouTube</title>
<style>body{margin:0;background:#0f0f0f;font-family:Roboto,Arial,sans-serif;color:#f1f1f1}
.ytp-chrome-bottom{position:absolute;left:0;right:0;bottom:0;height:48px;background:linear-gradient(transparent,rgba(0,0,0,.6));display:flex;align-items:center;justify-content:space-between;padding:0 12px;box-sizing:border-box}
.ytp-right-controls{display:flex;gap:6px;align-items:center}.ytp-button{background:none;border:0;color:#fff;font:600 14px Roboto,Arial;cursor:pointer;height:36px;min-width:36px}
.bar{position:absolute;left:12px;right:12px;bottom:46px;height:4px;background:rgba(255,255,255,.3)}.bar i{display:block;height:100%;width:22%;background:#f00}
h1{font-size:20px;margin:14px 24px 4px}p.c{margin:0 24px;color:#aaa;font-size:14px}</style></head><body>
<div id="movie_player" class="html5-video-player" style="position:relative;width:1280px;height:720px;background:#000;overflow:hidden">
 <video class="html5-main-video" src="/demo.mp4" muted playsinline style="width:100%;height:100%"></video>
 <div class="ytp-caption-window-container"></div>
 <div class="bar"><i></i></div>
 <div class="ytp-chrome-bottom"><span style="font-size:13px">▶ &nbsp; 🔊 &nbsp; 0:13 / 1:00</span><div class="ytp-right-controls"><button class="ytp-button" title="Tự động phát">⏵</button><button class="ytp-button ytp-subtitles-button" aria-pressed="false">CC</button><button class="ytp-button">⚙</button><button class="ytp-button">⛶</button></div></div>
</div>
<h1>3 thói quen giúp học nhanh hơn (video mẫu)</h1><p class="c">Video mẫu dùng để minh họa Philomath</p>
<script>
 const p = document.getElementById('movie_player');
 const resp = {videoDetails:{videoId:'DEMO00001', title:'3 thói quen giúp học nhanh hơn', lengthSeconds:'60'},
   captions:{playerCaptionsTracklistRenderer:{captionTracks:[{languageCode:'en', kind:'asr', baseUrl:'https://www.youtube.com/api/timedtext?v=DEMO00001&lang=en&kind=asr'}]}}};
 p.getPlayerResponse = () => resp; p.loadModule = () => {};
 p.setOption = () => { const x = new XMLHttpRequest(); x.open('GET', '/api/timedtext?v=DEMO00001&lang=en&kind=asr&pot=GUIDE&fmt=json3'); x.send(); };
</script></body></html>"""
ARTICLE = ("<!doctype html><html><head><meta charset='utf-8'><title>Learning in Public</title></head>"
           "<body style='max-width:720px;margin:40px auto;font:19px/1.6 Georgia,serif;color:#222;background:#fff'><h1 style='font-size:34px'>Learning in Public</h1>"
           + "".join(f"<p>{en}</p>" for en, _ in PARAS[1:]) + "</body></html>")

def route_youtube(route):
    u = route.request.url
    if "/watch" in u: return route.fulfill(status=200, content_type="text/html", body=PLAYER)
    if "/demo.mp4" in u:
        data = MP4.read_bytes(); rng = route.request.headers.get("range")
        if rng:
            a, _, b = rng.replace("bytes=", "").partition("-"); a = int(a or 0); b = int(b) if b else len(data) - 1
            return route.fulfill(status=206, body=data[a:b + 1], headers={"Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Content-Range": f"bytes {a}-{b}/{len(data)}", "Content-Length": str(b - a + 1)})
        return route.fulfill(status=200, body=data, headers={"Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Content-Length": str(len(data))})
    if "/api/timedtext" in u: return route.fulfill(status=200, content_type="application/json", body=JSON3)
    return route.fulfill(status=204, body="")

def shot(pg, name, **kw):
    path = SHOTS / name
    pg.screenshot(path=str(path), **kw)
    print("ảnh", path, flush=True)

with sync_playwright() as pw:
    exe = os.environ.get("PHILO_CHROMIUM") or next(iter(sorted(glob.glob(os.path.expandvars(r"%LOCALAPPDATA%\ms-playwright\chromium-*\chrome-win64\chrome.exe")), reverse=True)), None)
    ctx = pw.chromium.launch_persistent_context(str(tmp / "profile"), executable_path=exe, headless=False, viewport={"width": 1280, "height": 800}, locale="vi-VN",
        args=[f"--disable-extensions-except={ext}", f"--load-extension={ext}", "--window-position=-2400,0", "--autoplay-policy=no-user-gesture-required"])
    ctx.route("https://www.youtube.com/**", route_youtube)
    ctx.route("https://example.com/**", lambda r: r.fulfill(status=200, content_type="text/html", body=ARTICLE))
    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=15000)
    ext_id = sw.url.split("/")[2]
    time.sleep(1.0)
    opts = next((p for p in ctx.pages if "options.html" in p.url), None) or ctx.new_page()
    if "options.html" not in opts.url: opts.goto(f"chrome-extension://{ext_id}/src/options.html")
    settings = {"provider": "gemini", "geminiKey": "AIza-mau-de-chup-anh", "geminiModel": "gemini-flash-lite-latest", "geminiBase": f"http://127.0.0.1:{PORT}/v1beta/openai",
                "display": "bilingual", "fontSize": 26, "dub": False, "dubSource": "auto", "duck": 0.15}
    opts.evaluate("s => chrome.storage.local.set({settings: s, keysTipShown: true})", settings)
    opts.reload(); opts.wait_for_selector("#geminiKey")
    opts.wait_for_timeout(500)
    shot(opts, "cai-dat.png", clip={"x": 262, "y": 0, "width": 756, "height": 660})
    opts.locator("#shortcuts").scroll_into_view_if_needed(); opts.wait_for_timeout(300)
    opts.locator("#shortcuts").screenshot(path=str(SHOTS / "cai-dat-phim.png")); print("ảnh cai-dat-phim.png")

    # ---------- Video ----------
    page = ctx.new_page(); page.set_viewport_size({"width": 1280, "height": 800})
    page.goto(WATCH); page.wait_for_selector(".philo-btn", timeout=15000)
    page.evaluate("document.querySelector('video').play()")
    page.wait_for_function("document.querySelector('video').currentTime > 0.3", timeout=10000)
    page.click(".philo-btn")
    page.wait_for_function("(document.querySelector('.philo-overlay .philo-vi')?.textContent || '').length > 5", timeout=20000)
    page.evaluate("document.querySelector('video').currentTime = 12.5")
    page.wait_for_function("(document.querySelector('.philo-overlay .philo-vi')?.textContent || '').includes('đổi chủ đề')", timeout=20000)
    page.evaluate("document.querySelector('video').pause()")
    page.wait_for_timeout(2600)  # chip tiến độ tự ẩn
    page.evaluate("document.querySelector('.philo-chip').style.display='none'")
    shot(page, "video.png", clip={"x": 0, "y": 0, "width": 1280, "height": 720})
    # Nút VI và chú thích phím
    page.hover(".philo-btn"); page.wait_for_timeout(300)
    title = page.get_attribute(".philo-btn", "title")
    print("chú thích nút VI:", title)
    page.evaluate("""t => { const b = document.querySelector('.philo-btn'); const r = b.getBoundingClientRect();
      const d = document.createElement('div'); d.id = 'tip'; d.textContent = t;
      Object.assign(d.style, {position:'fixed', left: (r.left - 150) + 'px', top: (r.top - 40) + 'px', background:'rgba(28,28,28,.92)', color:'#fff', font:'13px Roboto,Arial', padding:'6px 9px', borderRadius:'4px', zIndex: 99999});
      document.body.appendChild(d);
      const o = document.createElement('div'); o.id = 'ring'; Object.assign(o.style, {position:'fixed', left:(r.left-5)+'px', top:(r.top-3)+'px', width:(r.width+10)+'px', height:(r.height+6)+'px', border:'3px solid #f0a35e', borderRadius:'8px', zIndex:99999, pointerEvents:'none'});
      document.body.appendChild(o); }""", title)
    shot(page, "nut-vi.png", clip={"x": 760, "y": 560, "width": 520, "height": 160})
    page.evaluate("document.getElementById('tip').remove(); document.getElementById('ring').remove()")
    # Bảng phím (H)
    page.click("h1"); page.keyboard.press("h"); page.wait_for_timeout(700)
    shot(page, "bang-phim.png", clip={"x": 480, "y": 0, "width": 800, "height": 800})
    page.evaluate("document.querySelector('.philo-toast').style.display='none'")
    tab_id = opts.evaluate("async () => (await chrome.tabs.query({url: 'https://www.youtube.com/*'}))[0].id")

    # ---------- Popup (đặt như một trang, trỏ vào tab video) ----------
    pop = ctx.new_page(); pop.set_viewport_size({"width": 348, "height": 600})
    pop.goto(f"chrome-extension://{ext_id}/src/popup.html?tab={tab_id}"); pop.wait_for_timeout(900)
    h = pop.evaluate("document.documentElement.scrollHeight")
    shot(pop, "popup.png", clip={"x": 0, "y": 0, "width": 348, "height": min(h, 600)})
    pop.close()

    # ---------- Khung học ----------
    sp = ctx.new_page(); sp.set_viewport_size({"width": 400, "height": 720})
    sp.goto(f"chrome-extension://{ext_id}/src/sidepanel.html?tab={tab_id}"); sp.wait_for_timeout(1200)
    shot(sp, "khung-hoc.png")
    sp.click("nav button[data-pane=qa]")
    sp.fill("#question", "Video nói những thói quen nào?"); sp.click("#ask")
    sp.wait_for_function("document.querySelectorAll('#chat .a .ts').length >= 1", timeout=20000)
    sp.wait_for_timeout(400)
    shot(sp, "hoi-dap.png")
    sp.close()

    # ---------- Bài viết ----------
    art = ctx.new_page(); art.set_viewport_size({"width": 1280, "height": 800})
    art.goto("https://example.com/learning-in-public"); art.wait_for_timeout(500)
    art_id = opts.evaluate("async () => (await chrome.tabs.query({url: 'https://example.com/*'}))[0].id")
    sw.evaluate("""async (id) => { const t = await chrome.tabs.get(id); await handleCommand('translate', t); }""", art_id)
    art.wait_for_function("document.querySelectorAll('.philo-vi-block').length >= 4 && ![...document.querySelectorAll('.philo-vi-block')].some(b => b.textContent.includes('đang dịch'))", timeout=30000)
    art.wait_for_timeout(1500)
    shot(art, "bai-viet.png")
    # Dịch đoạn bôi đen: tắt bản dịch trang cho dễ nhìn, bôi đen một câu rồi gọi lệnh Alt+W
    sw.evaluate("""async (id) => { const t = await chrome.tabs.get(id); await handleCommand('translate', t); }""", art_id)
    art.wait_for_timeout(500)
    art.evaluate("""s => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n;
      while ((n = w.nextNode()) && !n.nodeValue.includes(s));
      const i = n.nodeValue.indexOf(s); const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + s.length);
      getSelection().removeAllRanges(); getSelection().addRange(r); }""", SEL_EN)
    sw.evaluate("""async (id) => { const t = await chrome.tabs.get(id); await translateSelection(t); }""", art_id)
    art.wait_for_timeout(800)
    art.evaluate("document.querySelector('.philo-bar') && (document.querySelector('.philo-bar').style.display='none')")
    art.evaluate("scrollTo(0, 0)"); art.wait_for_timeout(200)
    shot(art, "boi-den.png", clip={"x": 200, "y": 0, "width": 880, "height": 500})
    # Trang Hướng dẫn (để soát, không đưa vào tiện ích)
    gd = ctx.new_page(); gd.set_viewport_size({"width": 1280, "height": 900})
    gd.goto(f"chrome-extension://{ext_id}/src/guide.html"); gd.wait_for_timeout(800)
    broken = gd.evaluate("[...document.images].filter(i => !i.complete || !i.naturalWidth).map(i => i.src)")
    print("ảnh hỏng trong trang hướng dẫn:", broken)
    gd.screenshot(path=str(WORK / "guide-page.png"), full_page=True); print("ảnh", WORK / "guide-page.png")
    ctx.close()

srv.shutdown()
shutil.rmtree(tmp, ignore_errors=True)
print("Xong. Ảnh ở", SHOTS)
