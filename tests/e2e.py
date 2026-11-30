"""Kiểm đầu-cuối Philomath trong Chromium thật, với trang giả YouTube và máy chủ giả Kyma (không tốn tiền).

python tests/e2e.py <thư mục fixture từ make_fixture.py> [--real-kyma <file .env có KYMA_API_KEY>]

Không chạm YouTube thật. Bản kiểm chép tiện ích ra thư mục tạm và thêm quyền <all_urls> + 127.0.0.1
chỉ cho bản kiểm (để chèn script dịch trang và gọi máy chủ giả); bản thật không đổi.
"""
import json, re, shutil, subprocess, sys, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
FIX = Path(sys.argv[1])
REAL_KEY = None
if "--real-kyma" in sys.argv:
    env = Path(sys.argv[sys.argv.index("--real-kyma") + 1]).read_text(encoding="utf-8")
    REAL_KEY = re.search(r"^KYMA_API_KEY=(.+)$", env, re.M).group(1).strip().strip('"')
PORT = 8799
NL = chr(10)
VI_JS = "(() => { const t = document.querySelector('.philo-overlay .philo-vi')?.textContent || ''; return REAL ? (t && t !== '…') : t.startsWith('VI:'); })()"
OUT = FIX / "e2e-out"
OUT.mkdir(exist_ok=True)
results = []

def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(("ĐẠT  " if ok else "HỎNG ") + name + (f" — {detail}" if detail else ""), flush=True)

# ---------------- Máy chủ giả Kyma ----------------
stats = {"ctx": 0, "translate": 0, "page": 0, "qa": 0, "tts": 0, "tts_429": 0, "tts_live": 0, "tts_max": 0, "tts_voice": "", "other": 0, "translated_ids": 0, "fail_turbo": False, "tts_hd": 0, "tts_502": 0, "cjk_sent": 0, "nodau_sent": 0, "auth": [], "broken": 0, "stream": 0, "slow": 0, "sel": 0, "hang": 0}
tts_lock = threading.Lock()
SILENT = FIX / "silent.mp3"
if not SILENT.exists():
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", "0.6", "-q:a", "9", str(SILENT)], check=True)

class Mock(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()
    def do_GET(self):
        if self.path.endswith("/models"):
            # Danh sách model kiểu Kyma (có type) và kiểu Google (models/…), trộn cả model không phải chữ để kiểm bộ lọc
            ids = [{"id": "gemini-3.5-flash-lite", "type": "language"}, {"id": "deepseek-v4-flash", "type": "language"}, {"id": "qwen3-embedding-8b", "type": "embedding"}] \
                if "/gemini/" not in self.path else [{"id": "models/gemini-flash-lite-latest"}, {"id": "models/gemini-flash-latest"}, {"id": "models/gemini-2.9-pro"}, {"id": "models/text-embedding-004"}, {"id": "models/gemini-2.9-flash-tts"}]
            body = json.dumps({"object": "list", "data": ids}).encode()
            self.send_response(200); self._cors(); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(body); return
        if self.path.startswith("/fail-turbo/"): stats["fail_turbo"] = self.path.endswith("/on")
        body = json.dumps(stats).encode()
        self.send_response(200); self._cors(); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(body)
    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0)); req = json.loads(self.rfile.read(n) or b"{}")
        if self.path.endswith("/audio/speech"):
            # Kiểu lỗi Kyma ngày 27/11: giọng Turbo trả 502
            if stats["fail_turbo"] and req.get("model") == "minimax-speech-turbo":
                stats["tts_502"] += 1
                self.send_response(502); self._cors(); self.send_header("Content-Type", "application/json"); self.end_headers()
                self.wfile.write(b'{"error":{"message":"upstream error","code":"upstream_error"}}'); return
            if req.get("model") == "minimax-speech-hd": stats["tts_hd"] += 1
            # Giống Kyma thật: không xếp hàng, quá 1 yêu cầu giọng đọc cùng lúc thì trả 429 ngay
            with tts_lock:
                if stats["tts_live"] >= 1:
                    stats["tts_429"] += 1
                    self.send_response(429); self._cors(); self.send_header("Retry-After", "1"); self.send_header("Content-Type", "application/json"); self.end_headers()
                    self.wfile.write(b'{"error":{"message":"Too many concurrent audio jobs (1/1, Tier 0)","code":"audio_concurrent_limit"}}'); return
                stats["tts_live"] += 1; stats["tts"] += 1; stats["tts_max"] = max(stats["tts_max"], stats["tts_live"]); stats["tts_voice"] = req.get("voice_id", "")
            time.sleep(0.4)
            with tts_lock:
                stats["tts_live"] -= 1
            data = SILENT.read_bytes()
            self.send_response(200); self._cors(); self.send_header("Content-Type", "audio/mpeg"); self.send_header("X-Kyma-Cost-USD", "0.0004"); self.end_headers(); self.wfile.write(data); return
        stats["auth"].append(self.headers.get("Authorization", "")[7:] + "@" + ("gemini" if "/gemini/" in self.path else "kyma") + ":" + str(req.get("model")))
        if self.headers.get("Authorization", "").endswith("bad-gem-key"):
            # Google trả 400 (không phải 401) khi key sai
            self.send_response(400); self._cors(); self.send_header("Content-Type", "application/json"); self.end_headers()
            self.wfile.write(b'[{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}]'); return
        if req.get("model") == "daily-out" or self.headers.get("Authorization", "").endswith("daily-key"):
            # Kiểu lỗi Gemini miễn phí hết lượt trong ngày (vòng 5, 28/11): 429 kèm quotaId theo ngày
            self.send_response(429); self._cors(); self.send_header("Content-Type", "application/json"); self.end_headers()
            self.wfile.write(b'[{"error":{"code":429,"message":"You exceeded your current quota. Please retry in 39s.","status":"RESOURCE_EXHAUSTED","details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}]}}]'); return
        if req.get("model") == "hang-model":
            # Kiểu Gemini QA 30/11: không trả lời gì (đứng 0% mấy phút); bản kiểm đặt thời gian chờ ngắn hơn 12 giây
            stats["hang"] += 1; time.sleep(12); return
        if req.get("model") == "broken-model":
            # Kiểu lỗi người dùng gặp 27/11: chọn model khác mặc định thì Kyma báo lỗi
            stats["broken"] += 1
            self.send_response(400); self._cors(); self.send_header("Content-Type", "application/json"); self.end_headers()
            self.wfile.write(b'{"error":{"message":"Model broken-model is not available for your tier","code":"model_not_available"}}'); return
        sysm = req["messages"][0]["content"]; user = req["messages"][-1]["content"]
        if "chuẩn bị dịch phụ đề" in sysm:
            stats["ctx"] += 1; time.sleep(1.2)
            content = json.dumps({"chu_de": "AI và startup", "nguoi_noi": "Guillermo Rauch, CEO Vercel", "xung_ho": "tôi - bạn", "thuat_ngu": [{"goc": "coding agent", "dich_hoac_giu": "coding agent"}]})
        elif "Bạn dịch phụ đề video" in sysm or "Dịch các đoạn văn" in sysm:
            arr = json.loads(user)
            key = "page" if "Dịch các đoạn văn" in sysm else "translate"
            stats[key] += 1; stats["translated_ids"] += len(arr) if key == "translate" else 0
            time.sleep(0.8 + 0.02 * len(arr))
            if any("SLOWPAGE" in o["src"] for o in arr): stats["slow"] += 1; time.sleep(6)
            # Bỏ sót câu thứ 3 ở lần gọi đầu để kiểm việc gọi lại phần thiếu
            out = [{"id": o["id"], "vi": "VI: " + o["src"][:60] + " (đã dịch sang tiếng Việt có dấu đầy đủ)"} for i, o in enumerate(arr) if not (key == "translate" and stats["translate"] == 1 and i == 2) and "SKIPME" not in o["src"]]
            # Lần đầu gặp đoạn CJKTEST: model lẫn chữ Trung (như "nhà设计 web")
            srcs = {o["id"]: o["src"] for o in arr}
            for o in out:
                if "CJKTEST" in srcs[o["id"]] and stats["cjk_sent"] == 0: stats["cjk_sent"] += 1; o["vi"] += " bởi các nhà设计 web"
                # Lần đầu gặp đoạn NODAU: model trả chữ không dấu (như báo cáo QA 27/11, bài greatwork)
                if "NODAU" in srcs[o["id"]] and stats["nodau_sent"] == 0: stats["nodau_sent"] += 1; o["vi"] = "Ban chat cua su tham vong lam tram trong them van de nay"
            content = "```json\n" + json.dumps(out, ensure_ascii=False) + "\n```"
        elif "bôi đen" in sysm:
            stats["sel"] += 1; content = "VI-SEL: " + user[:50]
        elif "trợ lý học tập" in sysm:
            stats["qa"] += 1; time.sleep(0.5)
            content = "Video không nói về điều này." if "pizza" in user else "Ý chính: tập trung vào một ngách trước [0:12], rồi mở rộng [1:05]. Nhắc lại ở [0:30, 1:10]."
        else:
            stats["other"] += 1; content = "OK"
        if req.get("stream"):
            # Dòng chảy SSE như Gemini (OpenAI-compatible): chia câu trả lời thành vài mẩu
            stats["stream"] += 1
            self.send_response(200); self._cors(); self.send_header("Content-Type", "text/event-stream"); self.end_headers()
            k = max(1, len(content) // 3)
            for i in range(0, len(content), k):
                self.wfile.write(("data: " + json.dumps({"model": req.get("model"), "choices": [{"delta": {"content": content[i:i + k]}}]}, ensure_ascii=False) + NL + NL).encode()); self.wfile.flush()
            self.wfile.write(("data: " + json.dumps({"choices": [{"delta": {}, "finish_reason": "stop"}]}) + NL + NL + "data: [DONE]" + NL + NL).encode())
            return
        body = json.dumps({"model": req.get("model"), "choices": [{"message": {"content": content}}], "usage": {"cost": 0.0005}}).encode()
        self.send_response(200); self._cors(); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(body)

srv = ThreadingHTTPServer(("127.0.0.1", PORT), Mock)
threading.Thread(target=srv.serve_forever, daemon=True).start()

# ---------------- Bản tiện ích cho kiểm ----------------
tmp = Path(tempfile.mkdtemp(prefix="philo-e2e-", dir=str(FIX)))
ext = tmp / "ext"
shutil.copytree(ROOT / "extension", ext)
man = json.loads((ext / "manifest.json").read_text(encoding="utf-8"))
man["host_permissions"] += ["<all_urls>", "http://127.0.0.1/*"]
(ext / "manifest.json").write_text(json.dumps(man, indent=1), encoding="utf-8")

WATCH = "https://www.youtube.com/watch?v=FIXTURE01"
FIXHTML = """<!doctype html><html><head><meta charset="utf-8"><title>Fixture: Guillermo Rauch 2 phút - YouTube</title></head><body style="margin:0;background:#0f0f0f">
<div id="movie_player" class="html5-video-player" style="position:relative;width:960px;height:540px;background:#000;overflow:hidden">
 <video class="html5-main-video" src="/fixture.mp4" muted playsinline style="width:100%;height:100%"></video>
 <div class="ytp-caption-window-container"><span class="ytp-caption-segment">native caption</span></div>
 <div class="ytp-chrome-bottom" style="position:absolute;bottom:0;right:0;height:40px"><div class="ytp-right-controls" style="display:flex"><button class="ytp-subtitles-button" aria-pressed="false">CC</button></div></div>
</div>
<script>
 const p = document.getElementById('movie_player');
 const resp = {videoDetails:{videoId:'FIXTURE01', title:'Fixture: Guillermo Rauch 2 phút', lengthSeconds:'120'},
   captions:{playerCaptionsTracklistRenderer:{captionTracks:[{languageCode:'en', kind:'asr', baseUrl:'https://www.youtube.com/api/timedtext?v=FIXTURE01&lang=en&kind=asr'}]}}};
 p.getPlayerResponse = () => resp; p.loadModule = () => {};
 p.setOption = () => { const x = new XMLHttpRequest(); x.open('GET', '/api/timedtext?v=FIXTURE01&lang=en&kind=asr&pot=TESTPOT&fmt=json3'); x.send(); };
</script></body></html>"""
ARTICLE = "<!doctype html><html><head><meta charset='utf-8'><title>Why focus wins</title></head><body style='max-width:700px;margin:40px auto;font:18px Georgia'>" + "".join(
    f"<h2>Section {i}</h2><p>Startups should focus on one niche first and master it before expanding into adjacent markets. Paragraph number {i} explains why customers always chase the best product.</p>" for i in range(1, 13)) + "</body></html>"
# Kiểu trang Paul Graham: cả bài trong một thẻ <font>, đoạn cách nhau bằng <br><br>, có liên kết trong đoạn
PG = ("<!doctype html><html><head><meta charset='utf-8'><title>How to Get Startup Ideas</title></head><body><table><tr><td><font size='2' face='verdana'>"
      + "<br><br>".join(f"Paragraph {i}: the way to get startup ideas is not to try to think of startup ideas, but to <a href='#'>look for problems</a> you have yourself, number {i}." + (" SKIPME this one stays untranslated." if i == 4 else "") + (" CJKTEST" if i == 6 else "") + (" NODAU" if i == 7 else "") + (" <font color='#999999'>[<a href='#'>1</a>]</font>" if i == 2 else "") for i in range(1, 9))
      + "</font></td></tr></table></body></html>")

PG_INJECT = """async (id) => { await chrome.scripting.insertCSS({target: {tabId: id}, files: ['src/page.css']});
    await chrome.scripting.executeScript({target: {tabId: id}, files: ['src/lib/core.js', 'src/page.js']}); }"""
# Bản Việt của đoạn i phải nằm sau "Paragraph i:" và trước "Paragraph i+1:" trong thứ tự tài liệu
PG_ORDER_JS = r"""() => {
  const font = document.querySelector('font');
  const walker = document.createTreeWalker(font, NodeFilter.SHOW_TEXT);
  let lastPara = 0, ok = true, seen = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const inVi = n.parentElement.closest('.philo-vi-block');
    const m = n.nodeValue.match(/Paragraph (\d+):/);
    if (!m) continue;
    const i = Number(m[1]);
    if (inVi) { seen++; if (i !== lastPara) ok = false; } else lastPara = i;
  }
  return ok && seen === 7;
}"""

def route_youtube(route):
    u = route.request.url
    if "/watch" in u: return route.fulfill(status=200, content_type="text/html", body=FIXHTML)
    if "/fixture.mp4" in u:
        data = (FIX / "fixture.mp4").read_bytes()
        rng = route.request.headers.get("range")
        if rng:
            a, _, b = rng.replace("bytes=", "").partition("-")
            a = int(a or 0); b = int(b) if b else len(data) - 1
            return route.fulfill(status=206, body=data[a:b + 1], headers={"Content-Type": "video/mp4", "Accept-Ranges": "bytes",
                                 "Content-Range": f"bytes {a}-{b}/{len(data)}", "Content-Length": str(b - a + 1)})
        return route.fulfill(status=200, body=data, headers={"Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Content-Length": str(len(data))})
    if "/api/timedtext" in u:
        assert "pot=" in u
        return route.fulfill(status=200, content_type="application/json", body=(FIX / "timedtext-asr.json3").read_text(encoding="utf-8"))
    return route.fulfill(status=204, body="")

with sync_playwright() as pw:
    import glob, os
    exe = os.environ.get("PHILO_CHROMIUM") or next(iter(sorted(glob.glob(os.path.expandvars(r"%LOCALAPPDATA%\ms-playwright\chromium-*\chrome-win64\chrome.exe")), reverse=True)), None)
    ctx = pw.chromium.launch_persistent_context(str(tmp / "profile"), executable_path=exe, headless=False, viewport={"width": 1280, "height": 800},
        args=[f"--disable-extensions-except={ext}", f"--load-extension={ext}", "--window-position=-2400,0", "--autoplay-policy=no-user-gesture-required"])
    ctx.route("https://www.youtube.com/**", route_youtube)
    ctx.route("https://example.com/**", lambda r: r.fulfill(status=200, content_type="text/html", body=PG if "/pg" in r.request.url else ARTICLE.replace("Paragraph number", "SLOWPAGE Paragraph number") if "/slow" in r.request.url else ARTICLE))
    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=15000)
    ext_id = sw.url.split("/")[2]
    check("Tiện ích nạp được, service worker chạy", bool(ext_id), ext_id)

    opts = ctx.pages[0] if ctx.pages else ctx.new_page()
    time.sleep(1.0)
    opts = next((p for p in ctx.pages if "options.html" in p.url), None) or ctx.new_page()
    if "options.html" not in opts.url: opts.goto(f"chrome-extension://{ext_id}/src/options.html")
    settings = {"key": REAL_KEY or "test-key", "model": "gemini-3.5-flash-lite", "display": "bilingual", "fontSize": 26, "dub": False, "dubSource": "auto", "duck": 0.15}
    if not REAL_KEY: settings["apiBase"] = f"http://127.0.0.1:{PORT}/v1"
    opts.evaluate("s => chrome.storage.local.set({settings: s})", settings)
    opts.reload(); opts.wait_for_selector("#key")
    check("Trang Cài đặt hiện key đã lưu", opts.input_value("#key") == settings["key"])
    check("Bảng thuật ngữ mặc định có MRR", "MRR" in opts.input_value("#glossary"))
    opts.screenshot(path=str(OUT / "01-cai-dat.png"), full_page=True)

    def ext_call(code, arg=None):
        return opts.evaluate(code, arg)
    def tab_state():
        return ext_call("""async () => { const [t] = await chrome.tabs.query({url: 'https://www.youtube.com/*'});
            return await chrome.tabs.sendMessage(t.id, {type: 'philo:get-state'}); }""")

    # ---------- Video ----------
    page = ctx.new_page()
    page.goto(WATCH)
    page.wait_for_selector(".philo-btn", timeout=15000)
    check("Nút VI hiện trên trình phát", page.is_visible(".philo-btn"))
    page.evaluate("document.querySelector('video').play()")
    page.wait_for_function("document.querySelector('video').currentTime > 0.5", timeout=10000)
    t_click = time.time()
    page.click(".philo-btn")
    page.wait_for_function(VI_JS.replace('REAL', 'true' if REAL_KEY else 'false'), timeout=20000)
    first = time.time() - t_click
    check("Phụ đề Việt đầu tiên hiện ≤ 10 giây", first <= 10, f"{first:.1f} giây")
    check("Phụ đề gốc YouTube bị ẩn khi đang dịch", not page.is_visible(".ytp-caption-window-container"))
    page.screenshot(path=str(OUT / "02-phu-de.png"))

    page.wait_for_timeout(25000)
    vstate = page.evaluate("({t: document.querySelector('video').currentTime, paused: document.querySelector('video').paused, rs: document.querySelector('video').readyState})")
    print("  video sau 25 giây:", vstate)
    st = tab_state()
    log = [x for x in st["log"] if not x["sau_tua"]]
    over = [x for x in log if x["latency"] > 0.5]
    check("Câu đã dịch sẵn: độ trễ ≤ 0,5 giây (xem liên tục 25 giây)", len(log) >= 5 and not over,
          f"{len(log)} câu, {len(over)} câu trễ > 0,5 s, lớn nhất {max([x['latency'] for x in log] or [0]):.2f} s")
    check("Gom phụ đề tự động thành câu dễ đọc (≤ 18 từ, ≤ 7,5 giây)", all(len(x["src"].split()) <= 18 and x["end"] - x["start"] <= 7.5 for x in st["sents"]), f"{len(st['sents'])} câu từ 50 dòng phụ đề; vượt: " + "; ".join(f"{x['end']-x['start']:.1f}s/{len(x['src'].split())} từ: {x['src'][:50]}" for x in st["sents"] if len(x["src"].split()) > 18 or x["end"] - x["start"] > 7.5))
    s0 = st["sents"][0]
    check("Câu có mốc thời gian hợp lệ", all(s["end"] >= s["start"] for s in st["sents"]) and s0["start"] < 5, f"câu 1: {s0['src'][:60]}…")

    # Tua tới chỗ chưa dịch (có thể đã dịch nền) → câu đầu sau tua ≤ 10 s
    page.evaluate("document.querySelector('video').currentTime = 95")
    t_seek = time.time()
    try:
        page.wait_for_function(VI_JS.replace('REAL', 'true' if REAL_KEY else 'false') + " && document.querySelector('video').currentTime > 95", timeout=15000)
    except Exception:
        print("  gỡ lỗi:", page.evaluate("({t: document.querySelector('video').currentTime, paused: document.querySelector('video').paused, txt: document.querySelector('.philo-overlay')?.innerText, disp: document.querySelector('.philo-overlay')?.style.display})"))
        raise
    check("Sau khi tua: phụ đề Việt hiện ≤ 10 giây", time.time() - t_seek <= 10, f"{time.time() - t_seek:.1f} giây")
    page.wait_for_timeout(12000)
    st = tab_state()
    after = [x for x in st["log"] if x["shownAt"] > 100 and not x["sau_tua"]]
    check("Sau tua: các câu tiếp theo lại ≤ 0,5 giây", not [x for x in after if x["latency"] > 0.5], f"{len(after)} câu sau mốc 100 s")
    stt = json.loads(json.dumps(ctx.request.get(f"http://127.0.0.1:{PORT}/stats").json())) if not REAL_KEY else {}
    if not REAL_KEY:
        check("Câu bị model bỏ sót được gọi dịch lại", len(st["vi"]) == len(st["sents"]) or stt["translate"] >= 2, f"{len(st['vi'])}/{len(st['sents'])} câu có bản dịch, {stt['translate']} lần gọi dịch")
        check("Rút ngữ cảnh đúng một lần", stt["ctx"] == 1, f"{stt['ctx']}")

    # ---------- Side panel ----------
    tab_id = ext_call("async () => (await chrome.tabs.query({url: 'https://www.youtube.com/*'}))[0].id")
    sp = ctx.new_page()
    sp.goto(f"chrome-extension://{ext_id}/src/sidepanel.html?tab={tab_id}")
    sp.wait_for_selector("#lineList .line", timeout=10000)
    n_lines = sp.locator("#lineList .line").count()
    check("Side panel: lời thoại song ngữ đủ câu", n_lines == len(st["sents"]), f"{n_lines} dòng")
    with sp.expect_download() as dl:
        sp.click("#exportSrt")
    srt_path = OUT / "xuat-phu-de.srt"; dl.value.save_as(str(srt_path))
    srt = srt_path.read_text(encoding="utf-8")
    check("Xuất phụ đề: file .srt song ngữ đủ câu", dl.value.suggested_filename.endswith(".srt") and srt.count(" --> ") == len(st["sents"]) and "VI: " in srt,
          f"{dl.value.suggested_filename}, {srt.count(' --> ')} khối")
    check("Xuất phụ đề: tên file ghi đúng model đã dịch, không ghi 'chưa đủ' khi đã dịch hết", settings["model"] in dl.value.suggested_filename and "chưa đủ" not in dl.value.suggested_filename, dl.value.suggested_filename)
    sp.locator("#lineList .line").nth(3).click()
    page.wait_for_timeout(800)
    cur = page.evaluate("document.querySelector('video').currentTime")
    check("Bấm một dòng → video nhảy tới đúng chỗ", abs(cur - st["sents"][3]["start"]) < 1.5, f"{cur:.1f} s so với {st['sents'][3]['start']:.1f} s")
    sp.locator("#lineList .line").nth(5).hover(); sp.locator("#lineList .line").nth(5).locator(".save").click()
    sp.click("nav button[data-pane=qa]")
    sp.fill("#question", "Ý chính của đoạn này là gì?")
    sp.click("#ask")
    sp.wait_for_selector("#chat .a .ts", timeout=30000)
    ts = sp.locator("#chat .a .ts").count()
    check("Hỏi đáp: câu trả lời có mốc thời gian bấm được", ts >= 1, sp.locator("#chat .a").last.inner_text()[:90])
    check("Hỏi đáp: hai mốc trong một ngoặc [0:30, 1:10] đều bấm được", ts == 4, f"{ts} mốc bấm được")
    sp.locator("#chat .a .ts").first.click(); page.wait_for_timeout(800)
    t_ts = int(sp.locator("#chat .a .ts").first.get_attribute("data-t"))
    cur = page.evaluate("document.querySelector('video').currentTime")
    check("Bấm mốc thời gian → nhảy đúng (±10 giây)", abs(cur - t_ts) <= 10, f"{cur:.1f} s, mốc {t_ts} s")
    sp.fill("#question", "Video nói gì về pizza?"); sp.click("#ask")
    deadline = time.time() + 30
    while time.time() < deadline and "không nói" not in sp.locator("#chat .a").last.inner_text():
        time.sleep(0.3)
    check("Hỏi điều video không nói → trả lời đúng câu từ chối", "không nói" in sp.locator("#chat .a").last.inner_text())
    sp.locator("#chat .a button[data-save]").first.click()
    sp.screenshot(path=str(OUT / "03-hoi-dap.png"))
    sp.click("nav button[data-pane=notes]")
    sp.fill("#ownNote", "Tập trung một ngách trước khi mở rộng."); sp.click("#addNote")
    sp.wait_for_timeout(500)
    n_notes = sp.locator("#noteList .note").count()
    check("Ghi chú: lưu câu thoại, câu trả lời, ghi chú tự viết", n_notes == 3, f"{n_notes} ghi chú")
    with sp.expect_download() as dl:
        sp.click("#exportMd")
    md = Path(dl.value.path()).read_text(encoding="utf-8")
    check("Xuất Markdown có đủ ghi chú và link mốc thời gian", md.count("\n- ") >= 3 and "youtube.com/watch?v=FIXTURE01&t=" in md)
    (OUT / "ghi-chu.md").write_text(md, encoding="utf-8")
    sp.screenshot(path=str(OUT / "04-ghi-chu.png"))
    with sp.expect_download() as dl:
        sp.click("nav button[data-pane=lines]"); sp.click("#exportLog")
    lg = json.loads(Path(dl.value.path()).read_text(encoding="utf-8"))
    (OUT / "nhat-ky-do-tre.json").write_text(json.dumps(lg, ensure_ascii=False, indent=1), encoding="utf-8")
    check("Xuất nhật ký độ trễ", lg["summary"]["cau_da_hien"] > 0, json.dumps(lg["summary"], ensure_ascii=False))

    # ---------- Ghi chú còn sau khi đóng mở lại ----------
    sp.close()
    sp = ctx.new_page(); sp.goto(f"chrome-extension://{ext_id}/src/sidepanel.html?tab={tab_id}")
    sp.click("nav button[data-pane=notes]"); sp.wait_for_timeout(500)
    check("Ghi chú còn sau khi mở lại khung", sp.locator("#noteList .note").count() == 3)
    sp.close()

    # ---------- Xem lại không gọi dịch ----------
    before = ctx.request.get(f"http://127.0.0.1:{PORT}/stats").json() if not REAL_KEY else None
    page.reload(); page.wait_for_selector(".philo-btn", timeout=15000)
    page.evaluate("document.querySelector('video').play()")
    t0 = time.time(); page.click(".philo-btn")
    page.wait_for_function(VI_JS.replace('REAL', 'true' if REAL_KEY else 'false'), timeout=10000)
    page.wait_for_timeout(2500)
    if not REAL_KEY:
        after_s = ctx.request.get(f"http://127.0.0.1:{PORT}/stats").json()
        check("Xem lại video đã dịch: hiện ngay, không gọi Kyma lần nữa", after_s["translate"] == before["translate"] and after_s["ctx"] == before["ctx"],
              f"{time.time() - t0:.1f} s, số lần gọi dịch {before['translate']}→{after_s['translate']}")

    # ---------- Lồng tiếng ----------
    if not REAL_KEY:
        vol0 = page.evaluate("document.querySelector('video').volume")
        # "Tự chọn" khi trình duyệt không có giọng Việt: không tốn tiền, không hạ tiếng gốc, báo dùng Edge
        tts0 = ctx.request.get(f"http://127.0.0.1:{PORT}/stats").json()["tts"]
        page.evaluate("document.querySelector('video').play()")
        opts.evaluate("s => chrome.storage.local.set({settings: s})", {**settings, "dub": True, "dubSource": "auto"})
        page.wait_for_timeout(3000)
        s0 = ctx.request.get(f"http://127.0.0.1:{PORT}/stats").json()
        toast = page.evaluate("document.querySelector('.philo-toast')?.textContent || ''")
        check("Lồng tiếng 'tự chọn' không có giọng Việt: không gọi giọng Kyma tốn phí", s0["tts"] == tts0, f"{s0['tts'] - tts0} lần gọi")
        check("… và không hạ tiếng gốc, báo dùng Edge", abs(page.evaluate("document.querySelector('video').volume") - vol0) < 0.01 and "Edge" in toast, toast[:70])
        opts.evaluate("s => chrome.storage.local.set({settings: s})", {**settings, "dub": False})
        page.wait_for_timeout(500)
        # Giọng Kyma (chọn rõ): gửi từng câu một, không bị 429, có giọng mới hạ tiếng gốc
        opts.evaluate("s => chrome.storage.local.set({settings: s})", {**settings, "dub": True, "dubSource": "kyma"})
        page.wait_for_timeout(8000)
        vol1 = page.evaluate("document.querySelector('video').volume")
        s1 = ctx.request.get(f"http://127.0.0.1:{PORT}/stats").json()
        check("Lồng tiếng Kyma: tiếng gốc nhỏ lại khi giọng đọc phát", vol1 < vol0 * 0.5, f"{vol0:.2f} → {vol1:.2f}")
        check("Lồng tiếng Kyma: gửi từng câu một (không vượt giới hạn cùng lúc)", s1["tts"] >= 2 and s1["tts_max"] == 1 and s1["tts_429"] == 0,
              f"{s1['tts']} câu, tối đa {s1['tts_max']} cùng lúc, {s1['tts_429']} lần bị 429")
        check("Lồng tiếng Kyma: dùng giọng tiếng Việt", s1["tts_voice"] == "Vietnamese_kindhearted_girl", s1["tts_voice"])
        page.evaluate("document.querySelector('video').pause()"); page.wait_for_timeout(600)
        check("Tạm dừng video: trả lại âm lượng gốc", abs(page.evaluate("document.querySelector('video').volume") - vol0) < 0.01)
        opts.evaluate("s => chrome.storage.local.set({settings: s})", {**settings, "dub": False})
        page.wait_for_timeout(800)
        check("Tắt lồng tiếng: trả lại âm lượng cũ", abs(page.evaluate("document.querySelector('video').volume") - vol0) < 0.01)
        # Máy chủ giọng Turbo lỗi 502 → tự chuyển sang giọng HD, vẫn đọc được
        ctx.request.get(f"http://127.0.0.1:{PORT}/fail-turbo/on")
        page.evaluate("document.querySelector('video').play()")
        opts.evaluate("s => chrome.storage.local.set({settings: s})", {**settings, "dub": True, "dubSource": "kyma"})
        page.wait_for_timeout(12000)
        s2 = ctx.request.get(f"http://127.0.0.1:{PORT}/stats").json()
        last = ext_call("async () => (await chrome.storage.local.get('ttsLastError')).ttsLastError")
        check("Giọng Turbo lỗi 502: chuyển sang giọng HD và vẫn đọc", s2["tts_502"] >= 1 and s2["tts_hd"] >= 1, f"{s2['tts_502']} lần 502, {s2['tts_hd']} câu giọng HD")
        check("Ghi lại lỗi giọng đọc gần nhất để chẩn đoán", bool(last) and last.get("status") == 502, json.dumps(last, ensure_ascii=False)[:120])
        opts.evaluate("s => chrome.storage.local.set({settings: s})", {**settings, "dub": False})
        ctx.request.get(f"http://127.0.0.1:{PORT}/fail-turbo/off")
        page.wait_for_timeout(800)

    # ---------- "Dịch lại" luôn bật lại VI (kể cả khi đang tắt) ----------
    yt_id = ext_call("async () => (await chrome.tabs.query({url: 'https://www.youtube.com/*'}))[0].id")
    if page.evaluate("document.querySelector('.philo-btn').classList.contains('philo-on')"): page.click(".philo-btn")
    # 0.3.1: "Dịch lại" giữ danh sách câu, chỉ xóa bản dịch (trình phát thật thường không tải lại phụ đề trong cùng trang)
    ext_call("async () => chrome.runtime.sendMessage({type: 'philo:retranslate', videoId: 'FIXTURE01'})")
    rec = ext_call("async () => { const r = (await chrome.storage.local.get('transcript:yt:FIXTURE01'))['transcript:yt:FIXTURE01']; return r && {n: r.sents.length, vi: Object.keys(r.vi).length}; }")
    check("'Dịch lại': giữ danh sách câu, xóa bản dịch cũ", bool(rec) and rec["n"] > 0 and rec["vi"] == 0, json.dumps(rec))
    page.evaluate("document.getElementById('movie_player').setOption = () => {}")  # trình phát không tải lại phụ đề
    r = ext_call("async (id) => chrome.tabs.sendMessage(id, {type: 'philo:restart'})", yt_id)
    check("Sau 'Dịch lại': nút VI tự bật", bool(r and r.get("active")) and page.evaluate("document.querySelector('.philo-btn').classList.contains('philo-on')"), json.dumps(r))
    page.wait_for_timeout(2500)
    nvi = ext_call("async () => Object.keys(((await chrome.storage.local.get('transcript:yt:FIXTURE01'))['transcript:yt:FIXTURE01'] || {}).vi || {}).length")
    check("Sau 'Dịch lại': dịch lại được dù trình phát không tải lại phụ đề", bool(r and r.get("active")) and nvi > 0, f"{nvi} câu đã dịch lại")

    # ---------- 0.3.2: AI không trả lời (QA 30/11) — chip báo chậm, rồi chuyển sang model dự phòng ----------
    if not REAL_KEY:
        page.click(".philo-btn")  # tắt VI
        ext_call("async () => chrome.runtime.sendMessage({type: 'philo:retranslate', videoId: 'FIXTURE01'})")
        opts.evaluate("s => chrome.storage.local.set({settings: s})", {**settings, "model": "hang-model", "reqTimeoutMs": 9000, "slowNoteMs": 2000})
        page.wait_for_timeout(300)
        h0 = stats["hang"]; t0 = time.time()
        ext_call("async (id) => chrome.tabs.sendMessage(id, {type: 'philo:restart'})", yt_id)
        try: page.wait_for_function("(document.querySelector('.philo-chip')?.textContent || '').includes('AI trả lời chậm')", timeout=8000); slow_ok = True
        except Exception: slow_ok = False
        check("AI không trả lời: chip trên video báo 'AI trả lời chậm, Philomath vẫn đang chờ'", slow_ok and stats["hang"] > h0,
              f"sau {time.time() - t0:.1f} s | " + page.inner_text(".philo-chip")[:110])
        try: page.wait_for_function(VI_JS.replace('REAL', 'false'), timeout=25000); fb_ok = True
        except Exception: fb_ok = False
        t_fb = time.time() - t0
        try: page.wait_for_function("(document.querySelector('.philo-chip')?.textContent || '').includes('trả lời quá chậm')", timeout=8000)
        except Exception: pass
        chip = page.inner_text(".philo-chip")
        check("Model treo: chuyển sang model dự phòng sau một lần chờ (không thử lại model treo nhiều lần)", fb_ok and t_fb < 22 and "trả lời quá chậm" in chip and "gemini-3.5-flash-lite" in chip,
              f"phụ đề Việt sau {t_fb:.1f} s, {stats['hang'] - h0} lần gọi model treo | " + chip[:110])
        opts.evaluate("s => chrome.storage.local.set({settings: s})", settings)
        page.wait_for_timeout(500)

    # ---------- Phím tắt (gọi thẳng hàm xử lý phím trong service worker; Playwright không bấm được phím của trình duyệt) ----------
    def sw_eval(code, arg=None):
        ext_call("async () => chrome.runtime.sendMessage({type: 'philo:listen-state', tabId: -1}).catch(() => null)")  # đánh thức service worker
        w = ctx.service_workers[-1] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=15000)
        return w.evaluate(code, arg)
    CMD = "async ([cmd, pat]) => { const [t] = await chrome.tabs.query({url: pat}); await handleCommand(cmd, t); }"
    page.wait_for_function(VI_JS.replace('REAL', 'true' if REAL_KEY else 'false'), timeout=20000)
    bi0 = page.evaluate("document.documentElement.classList.contains('philo-bilingual')")
    sw_eval(CMD, ["mode", "https://www.youtube.com/*"]); page.wait_for_timeout(600)
    bi1 = page.evaluate("document.documentElement.classList.contains('philo-bilingual')")
    sw_eval(CMD, ["mode", "https://www.youtube.com/*"]); page.wait_for_timeout(600)
    bi2 = page.evaluate("document.documentElement.classList.contains('philo-bilingual')")
    check("Phím Alt+M trên YouTube: đổi song ngữ ↔ chỉ tiếng Việt, bấm lại thì về như cũ", bi0 != bi1 and bi2 == bi0, f"{bi0} → {bi1} → {bi2}")
    page.evaluate("document.querySelector('video').currentTime = 60"); page.wait_for_timeout(1500)
    t_before = page.evaluate("document.querySelector('video').currentTime")
    sw_eval(CMD, ["repeat", "https://www.youtube.com/*"]); page.wait_for_timeout(400)
    t_after = page.evaluate("document.querySelector('video').currentTime")
    check("Lệnh nghe lại câu (tự đặt phím): tua về đầu câu đang nói (lùi ít, không về 0)", 0 < t_before - t_after < 15 and t_after > 30, f"{t_before:.1f} → {t_after:.1f}")
    sw_eval(CMD, ["translate", "https://www.youtube.com/*"]); page.wait_for_timeout(800)
    off = not page.evaluate("document.querySelector('.philo-btn').classList.contains('philo-on')")
    sw_eval(CMD, ["translate", "https://www.youtube.com/*"]); page.wait_for_timeout(1500)
    on = page.evaluate("document.querySelector('.philo-btn').classList.contains('philo-on')")
    check("Phím Alt+V trên YouTube: tắt rồi bật lại VI", off and on, f"tắt={off}, bật lại={on}")
    # Phím trên trang YouTube khi đang bật VI (A/S/D, Q tự dừng, R lặp, E ẩn Việt, [ ] cỡ chữ, G ghi chú, H bảng phím)
    page.wait_for_function(VI_JS.replace('REAL', 'true' if REAL_KEY else 'false'), timeout=20000)
    page.evaluate("document.activeElement && document.activeElement.blur && document.activeElement.blur()")
    page.evaluate("document.querySelector('video').currentTime = 40; document.querySelector('video').play()"); page.wait_for_timeout(1500)
    t0 = page.evaluate("document.querySelector('video').currentTime")
    page.keyboard.press("d"); page.wait_for_timeout(300); t_d = page.evaluate("document.querySelector('video').currentTime")
    page.keyboard.press("a"); page.wait_for_timeout(300); t_a = page.evaluate("document.querySelector('video').currentTime")
    check("Phím D / A: sang câu sau rồi về câu trước", t_d > t0 and t_a < t_d, f"{t0:.1f} → D {t_d:.1f} → A {t_a:.1f}")
    page.keyboard.press("q"); page.keyboard.press("s")
    try: page.wait_for_function("document.querySelector('video').paused", timeout=15000); paused = True
    except Exception: paused = False
    t_p = page.evaluate("document.querySelector('video').currentTime")
    check("Phím Q: tự dừng ở cuối câu (S nghe lại câu)", paused and abs(t_p - t_a) < 15, f"dừng={paused} ở {t_p:.1f}")
    page.keyboard.press("q")
    page.keyboard.press("r"); page.evaluate("document.querySelector('video').play()")
    ts = []
    for _ in range(16): page.wait_for_timeout(500); ts.append(page.evaluate("document.querySelector('video').currentTime"))
    page.keyboard.press("r")
    check("Phím R: lặp mãi câu đang nói (không chạy quá câu)", max(ts) - min(ts) < 13 and any(ts[k + 1] < ts[k] for k in range(len(ts) - 1)), f"{min(ts):.1f}–{max(ts):.1f}")
    page.keyboard.press("e"); hv = page.evaluate("document.documentElement.classList.contains('philo-hide-vi') && getComputedStyle(document.querySelector('.philo-overlay .philo-vi')).display === 'none'")
    page.keyboard.press("e"); hv2 = page.evaluate("document.documentElement.classList.contains('philo-hide-vi')")
    check("Phím E: ẩn rồi hiện lại bản Việt", hv and not hv2)
    fs0 = ext_call("async () => (await chrome.storage.local.get('settings')).settings.fontSize || 26")
    page.keyboard.press("]"); page.wait_for_timeout(400)
    fs1 = ext_call("async () => (await chrome.storage.local.get('settings')).settings.fontSize")
    page.keyboard.press("["); page.wait_for_timeout(400)
    fs2 = ext_call("async () => (await chrome.storage.local.get('settings')).settings.fontSize")
    check("Phím ] / [: chữ phụ đề to rồi nhỏ lại (lưu vào Cài đặt)", fs1 == fs0 + 2 and fs2 == fs0, f"{fs0} → {fs1} → {fs2}")
    n0 = ext_call("async () => Object.keys(await chrome.storage.local.get(null)).filter((k) => k.startsWith('note:')).length")
    page.keyboard.press("g"); page.wait_for_timeout(500)
    n1 = ext_call("async () => Object.keys(await chrome.storage.local.get(null)).filter((k) => k.startsWith('note:')).length")
    check("Phím G: lưu câu đang nói vào ghi chú", n1 == n0 + 1, f"{n0} → {n1}")
    page.keyboard.press("h"); page.wait_for_timeout(300)
    tt = page.evaluate("document.querySelector('.philo-toast')?.innerText || ''")
    check("Phím H: hiện bảng phím tắt, có cả phím Alt đang đặt", "Phím tắt Philomath" in tt and "lặp" in tt and "Alt+V" in tt and "Alt+W" in tt, tt[:60].replace(chr(10), ' | '))
    page.keyboard.press("h"); page.wait_for_timeout(300)
    check("Phím H lần hai: đóng bảng phím", page.evaluate("getComputedStyle(document.querySelector('.philo-toast')).display") == "none")
    page.evaluate("document.querySelector('.philo-toast').style.display = 'none'")
    # 0.3.0: phím theo vị trí (Caps Lock vẫn chạy), bỏ phím V, G lấy câu trước nếu câu vừa hiện < 1 giây, tắt được phím một chữ
    vt = lambda: page.evaluate("document.querySelector('video').currentTime")
    page.evaluate("document.querySelector('video').pause(); document.querySelector('video').currentTime = 40"); page.wait_for_timeout(500)
    tc0 = vt(); page.evaluate("window.dispatchEvent(new KeyboardEvent('keydown', {key: 'D', code: 'KeyD', bubbles: true}))"); page.wait_for_timeout(400); tc1 = vt()
    check("Phím một chữ chạy cả khi bật Caps Lock (D hoa vẫn sang câu sau)", tc1 > tc0 + 0.5, f"{tc0:.1f} → {tc1:.1f}")
    bv0 = page.evaluate("document.documentElement.classList.contains('philo-bilingual')")
    page.keyboard.press("v"); page.wait_for_timeout(400)
    bv1 = page.evaluate("document.documentElement.classList.contains('philo-bilingual')")
    check("Phím V không còn đổi chế độ (đã có Alt+M)", bv0 == bv1)
    rec = ext_call("async () => (await chrome.runtime.sendMessage({type: 'philo:record', videoId: 'FIXTURE01'})).rec")
    ss = rec["sents"]; k = next(i for i, x in enumerate(ss) if x["start"] > 45)
    page.evaluate(f"document.querySelector('video').currentTime = {ss[k]['start'] + 0.3}"); page.wait_for_timeout(400)
    page.keyboard.press("g"); page.wait_for_timeout(500)
    last = ext_call("async () => { const all = await chrome.storage.local.get(null); return Object.entries(all).filter(([k]) => k.startsWith('note:')).map(([, v]) => v).sort((a, b) => b.createdAt - a.createdAt)[0]; }")
    check("Phím G ngay khi câu mới vừa hiện (< 1 giây): lưu câu trước", last and last.get("en") == ss[k - 1]["src"], (last or {}).get("en", "")[:50])
    ext_call("async () => { const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, singleKeys: false } }); }")
    page.evaluate("document.querySelector('video').pause()"); page.wait_for_timeout(400)
    tk0 = vt(); page.keyboard.press("d"); page.wait_for_timeout(400); tk1 = vt()
    ext_call("async () => { const { settings } = await chrome.storage.local.get('settings'); await chrome.storage.local.set({ settings: { ...settings, singleKeys: true } }); }")
    check("Cài đặt tắt phím một chữ: bấm D không làm gì", abs(tk1 - tk0) < 0.2, f"{tk0:.1f} → {tk1:.1f}")
    sk = ext_call("async () => (await chrome.runtime.sendMessage({type: 'philo:shortcuts'})).keys")
    check("Phím mặc định: Alt+V dịch, Alt+M song ngữ, Alt+P khung học, Alt+W dịch đoạn bôi đen; lệnh phụ không gán sẵn",
          sk.get("translate") == "Alt+V" and sk.get("mode") == "Alt+M" and sk.get("panel") == "Alt+P" and sk.get("selection") == "Alt+W" and not any(sk.get(x) for x in ["repeat", "options", "listen"]), json.dumps(sk))
    check("Nút VI có chú thích kèm phím tắt", "Alt+V" in (page.get_attribute(".philo-btn", "title") or ""), page.get_attribute(".philo-btn", "title"))
    page.evaluate("document.querySelector('video').play()")

    # ---------- Dịch trang bài viết ----------
    art = ctx.new_page(); art.goto("https://example.com/article")
    art_id = ext_call("async () => (await chrome.tabs.query({url: 'https://example.com/*'}))[0].id")
    ext_call("""async (id) => { await chrome.scripting.insertCSS({target: {tabId: id}, files: ['src/page.css']});
        await chrome.scripting.executeScript({target: {tabId: id}, files: ['src/lib/core.js', 'src/page.js']}); }""", art_id)
    t0 = time.time()
    art.wait_for_selector(".philo-vi-block", timeout=20000)
    check("Dịch trang: đoạn đang nhìn có bản Việt ≤ 20 giây", time.time() - t0 <= 20, f"{time.time() - t0:.1f} giây")
    art.wait_for_function("document.querySelectorAll('.philo-vi-block').length >= 12", timeout=30000)
    n = art.locator(".philo-vi-block").count()
    check("Dịch trang: đủ 12 đoạn văn (tiêu đề dưới 3 chữ bỏ qua đúng thiết kế)", n == 12, f"{n} khối")
    art.screenshot(path=str(OUT / "05-dich-trang.png"))
    r = ext_call("async () => chrome.runtime.sendMessage({type: 'philo:ask', kind: 'page', url: 'https://example.com/article', question: 'Bài nói gì?', history: []})")
    check("Hỏi đáp trên bài viết", bool(r.get("ok")), (r.get("answer") or r.get("error") or "")[:80])
    check("Thanh nổi bài viết ghi phím tắt trên nút", art.inner_text(".philo-bar [data-a=mode] kbd") == "Alt+M" and art.inner_text(".philo-bar [data-a=hide] kbd") == "Alt+V")
    # Dịch đoạn bôi đen (Alt+W): chưa bôi đen thì nhắc cách dùng; bôi đen thì hiện bản dịch ngay dưới
    SEL = "async ([pat]) => { const [t] = await chrome.tabs.query({url: pat}); await handleCommand('selection', t); }"
    BUB = "document.getElementById('philo-sel')?.shadowRoot?.querySelector('.v')?.textContent || ''"
    art.evaluate("getSelection().removeAllRanges()")
    sw_eval(SEL, ["https://example.com/article"]); art.wait_for_timeout(500)
    b0 = art.evaluate(BUB)
    art.keyboard.press("Escape"); art.wait_for_timeout(200)
    closed = art.evaluate("!document.getElementById('philo-sel')")
    art.evaluate("""() => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n;
        while ((n = w.nextNode()) && !(n.nodeValue.includes('Paragraph number 2') && !n.parentElement.closest('.philo-vi-block')));
        const r = document.createRange(); r.selectNodeContents(n); getSelection().removeAllRanges(); getSelection().addRange(r); }""")
    seltxt = art.evaluate("String(getSelection())")
    sel0 = stats["sel"]
    sw_eval(SEL, ["https://example.com/article"]); art.wait_for_timeout(1500)
    b1 = art.evaluate(BUB)
    check("Alt+W chưa bôi đen: nhắc cách dùng; Esc đóng khung", "Bôi đen" in b0 and closed, b0[:50])
    check("Alt+W dịch đoạn bôi đen: khung hiện bản dịch", b1.startswith("VI-SEL:") and stats["sel"] == sel0 + 1, b1[:60] + " | bôi đen: " + seltxt[:40])
    art.evaluate("document.getElementById('philo-sel')?.remove()")
    art.click(".philo-bar [data-a=hide]")
    check("Ẩn bản dịch trên trang", not art.is_visible(".philo-vi-block"))

    # Phím Alt+A trên bài viết: dịch trang; Alt+S: chỉ tiếng Việt; Alt+A lần nữa: ẩn bản dịch
    kp = ctx.new_page(); kp.goto("https://example.com/keys")
    sw_eval(CMD, ["translate", "https://example.com/keys"])
    try: kp.wait_for_function("document.querySelectorAll('.philo-vi-block').length >= 12", timeout=30000)
    except Exception: pass
    nk = kp.locator(".philo-vi-block").count()
    sw_eval(CMD, ["mode", "https://example.com/keys"]); kp.wait_for_timeout(400)
    vonly = kp.evaluate("document.documentElement.classList.contains('philo-vi-only')")
    sw_eval(CMD, ["translate", "https://example.com/keys"]); kp.wait_for_timeout(400)
    hid = kp.evaluate("document.documentElement.classList.contains('philo-hide')")
    check("Phím trên bài viết: Alt+V dịch trang, Alt+M chỉ tiếng Việt, Alt+V lần nữa ẩn bản dịch", nk == 12 and vonly and hid, f"{nk} đoạn, chỉ Việt={vonly}, ẩn={hid}")
    kp.close()

    # ---------- Trang kiểu Paul Graham (<font> + <br><br>) ----------
    # Bản dịch cũ đang lưu cho trang này (bản trước 0.1.1, không có v): đoạn 1 chữ gốc KHỚP nhưng bản dịch sai
    # (bản lỗi cũ đã ghi đè chữ gốc mới), đoạn 2 tách kiểu cũ. Cả hai không được dùng lại
    opts.evaluate("""() => chrome.storage.local.set({'page:https://example.com/pg': {url: 'https://example.com/pg', title: 'x', ids: [1, 2],
        blocks: ['Paragraph 1: the way to get startup ideas is not to try to think of startup ideas, but to look for problems you have yourself, number 1.', 'a quote'],
        vi: {1: 'BẢN CŨ SAI 1 khối gộp nhiều đoạn', 2: 'BẢN CŨ SAI 2'}, updatedAt: 1}})""")
    p0 = stats["page"]
    pg = ctx.new_page(); pg.goto("https://example.com/pg")
    pg_id = ext_call("async () => (await chrome.tabs.query({url: 'https://example.com/pg'}))[0].id")
    ext_call(PG_INJECT, pg_id)
    pg.wait_for_function("document.querySelectorAll('.philo-vi-block').length >= 7", timeout=30000)
    pg.wait_for_timeout(1500)
    n = pg.locator(".philo-vi-block:not(.philo-vi-fail)").count()
    check("Trang <br><br>: tách đủ 8 đoạn, dịch 7 (1 đoạn cố ý bị bỏ sót)", n == 7, f"{n} bản dịch")
    check("Trang <br><br>: bản Việt nằm ngay sau đúng đoạn của nó", pg.evaluate(PG_ORDER_JS))
    body0 = pg.evaluate("document.body.innerText")
    check("Bản dịch cũ của trang (tách đoạn kiểu cũ) không bị dùng lại", "BẢN CŨ" not in body0)
    check("Bản dịch mất dấu tiếng Việt được dịch lại", "Ban chat cua" not in body0 and (REAL_KEY or stats["nodau_sent"] == 1))
    if not REAL_KEY:
        pg.wait_for_timeout(2500)
        st = pg.inner_text(".philo-bar-st")
        check("Đoạn model bỏ sót mãi: dừng sau số lần thử có hạn (không gọi lại không dừng) và báo trên thanh",
              "chưa dịch được" in st and stats["page"] - p0 <= 6, f"{stats['page'] - p0} lần gọi | {st[:90]}")
        mark = pg.evaluate("(() => { const b = [...document.querySelectorAll('.philo-vi-fail')]; return b.map((v) => v.querySelector('.philo-retry')?.textContent || ''); })()")
        check("Đoạn chưa dịch được: có dòng 'Thử lại' ngay dưới đoạn đó (chỉ đoạn đó)", len(mark) == 1 and "Thử lại" in mark[0], json.dumps(mark, ensure_ascii=False))
        check("Thanh nổi: có nút 'Thử lại đoạn lỗi' và đếm đoạn lỗi", pg.is_visible(".philo-bar [data-a=retryall]"), pg.inner_text(".philo-bar-st")[:80])
        p1 = stats["page"]
        pg.click(".philo-vi-fail .philo-retry")
        for _ in range(20):
            if stats["page"] > p1: break
            pg.wait_for_timeout(250)
        pg.wait_for_timeout(2500)
        check("Bấm 'Thử lại' dưới đoạn: chỉ gửi lại đúng đoạn đó, rồi báo lại nếu vẫn lỗi",
              1 <= stats["page"] - p1 <= 3 and pg.evaluate("document.querySelectorAll('.philo-vi-fail .philo-retry').length") == 1, f"{stats['page'] - p1} lần gọi")
    check("Bản dịch lẫn chữ Trung được dịch lại / làm sạch", not re.search(r"[㐀-鿿]", body0) and (REAL_KEY or stats["cjk_sent"] == 1))
    check("Đoạn có chú thích chữ xám: bản Việt không nằm trong thẻ <font color>", pg.evaluate("[...document.querySelectorAll('.philo-vi-block')].every((v) => !v.closest('font[color]'))"))
    check("Bản dịch không nằm trong liên kết", pg.evaluate("[...document.querySelectorAll('.philo-vi-block')].every((v) => !v.closest('a'))"))
    pg.click(".philo-bar [data-a=mode]")
    body = pg.evaluate("document.body.innerText")
    check("'Chỉ tiếng Việt': đoạn chưa dịch vẫn hiện tiếng Anh", "SKIPME" in body)
    check("'Chỉ tiếng Việt': đoạn đã dịch ẩn tiếng Anh", "Paragraph 1: the way" not in body.replace("VI: Paragraph 1: the way", ""))
    pg.screenshot(path=str(OUT / "05b-trang-br.png"))
    pg.click(".philo-bar [data-a=hide]")
    body = pg.evaluate("document.body.innerText")
    check("'Ẩn bản dịch' khi đang 'Chỉ tiếng Việt': trả về đủ bản gốc tiếng Anh", "Paragraph 1: the way" in body and "Paragraph 8:" in body and "VI:" not in body)
    saved = ext_call("async () => (await chrome.storage.local.get('page:https://example.com/pg'))['page:https://example.com/pg']")
    check("Bản lưu trang mới có số phiên bản và không còn bản dịch cũ", saved.get("v") == 2 and "BẢN CŨ" not in json.dumps(saved, ensure_ascii=False))
    # Nút "Dịch lại" trên thanh bài viết: xóa bản lưu, dịch lại cả trang
    before = stats["page"]
    pg.once("dialog", lambda d: d.accept())
    pg.click(".philo-bar [data-a=redo]")
    # Chờ lượt dịch lại thật sự gọi model (tránh đọc bản dịch cũ còn trên trang trước khi nút kịp xóa)
    for _ in range(60):
        if stats["page"] > before: break
        pg.wait_for_timeout(500)
    pg.wait_for_function("[...document.querySelectorAll('.philo-vi-block')].filter((v) => v.offsetParent && v.textContent.trim()).length >= 7", timeout=30000)
    pg.wait_for_timeout(4000)  # để các lượt thử lại của đoạn bị bỏ sót chạy xong trước ca kế tiếp
    vis = pg.evaluate("[...document.querySelectorAll('.philo-vi-block')].filter((v) => v.offsetParent && v.textContent.trim()).length")
    check("Nút 'Dịch lại' của bài viết: gọi dịch lại và hiện lại bản dịch", stats["page"] > before and vis >= 7, f"{stats['page'] - before} lần gọi, {vis} đoạn hiện")

    # ---------- Nhà cung cấp: Google Gemini, model lỗi tự dùng model dự phòng, trang Cài đặt ----------
    if not REAL_KEY:
        gem = {**settings, "provider": "gemini", "geminiKey": "gem-key", "geminiModel": "gemini-flash-latest", "geminiBase": f"http://127.0.0.1:{PORT}/gemini/v1beta/openai"}
        opts.evaluate("s => chrome.storage.local.set({settings: s})", gem)
        n0 = len(stats["auth"])
        r = ext_call("async () => chrome.runtime.sendMessage({type: 'philo:ask', kind: 'page', url: 'https://example.com/article', question: 'Bài nói gì?', history: []})")
        used = stats["auth"][n0:]
        check("Chọn Google Gemini: hỏi đáp gọi Gemini bằng key Gemini và model Gemini đã chọn", bool(r.get("ok")) and used == ["gem-key@gemini:gemini-flash-latest"], json.dumps(used))
        check("Gemini: nhận câu trả lời dạng dòng chảy (Chrome không tắt service worker khi AI trả lời lâu)", stats["stream"] >= 1 and "[0:12]" in (r.get("answer") or ""), f"{stats['stream']} lần | " + (r.get("answer") or r.get("error") or "")[:60])
        # Dịch bài viết khi model đang chọn hết lượt: thanh nổi ghi đang dịch bằng model dự phòng
        opts.evaluate("s => chrome.storage.local.set({settings: s})", {**gem, "geminiModel": "daily-out"})
        fbp = ctx.new_page(); fbp.goto("https://example.com/fallback")
        fb_id = ext_call("async () => (await chrome.tabs.query({url: 'https://example.com/fallback'}))[0].id")
        ext_call(PG_INJECT, fb_id)
        fbp.wait_for_function("document.querySelectorAll('.philo-vi-block').length >= 12", timeout=40000)
        st = fbp.inner_text(".philo-bar-st")
        check("Bài viết, model hết lượt: thanh nổi báo đang dịch bằng model dự phòng", "hết lượt miễn phí hôm nay" in st and "gemini-flash-lite-latest" in st, st[:120])
        fbp.close()
        # 0.3.4 (QA 30/11, bài Paul Graham): thanh nổi báo chậm sớm, giữ dòng model dự phòng, chỉ một lý do suốt lượt dịch
        opts.evaluate("s => chrome.storage.local.set({settings: s})", {**gem, "geminiModel": "hang-model", "reqTimeoutMs": 9000})
        hp = ctx.new_page(); hp.goto("https://example.com/hangpage")
        hp_id = ext_call("async () => (await chrome.tabs.query({url: 'https://example.com/hangpage'}))[0].id")
        ext_call("async (id) => chrome.scripting.executeScript({target: {tabId: id}, func: () => { window.__philoSlowMs = 3000; }})", hp_id)
        ext_call(PG_INJECT, hp_id)
        try: hp.wait_for_function("(document.querySelector('.philo-bar-st')?.textContent || '').includes('AI trả lời chậm')", timeout=9000); ok_slow = True
        except Exception: ok_slow = False
        check("Bài viết, AI không trả lời: thanh nổi báo 'AI trả lời chậm' sau vài giây (không đợi 60 giây)", ok_slow, hp.inner_text(".philo-bar-st")[:110])
        notes = set()
        for _ in range(80):
            t = hp.inner_text(".philo-bar-st")
            if "đang dịch bằng" in t: notes.add(t.split(" · ")[0])
            if hp.evaluate("document.querySelectorAll('.philo-vi-block').length") >= 12 and "đang dịch" not in t.split(" · ")[-1]: break
            time.sleep(0.25)
        st_txt = hp.inner_text(".philo-bar-st")
        check("Bài viết, model treo: chỉ một lý do trên thanh suốt lượt dịch, dòng dự phòng còn đến cuối", len(notes) == 1 and "trả lời quá chậm" in st_txt and "gemini-flash-lite-latest" in st_txt,
              json.dumps(sorted(notes), ensure_ascii=False) + " | " + st_txt[:110])
        hp.close()
        opts.evaluate("s => chrome.storage.local.set({settings: s})", gem)
        # Chrome tắt service worker giữa lượt dịch bài viết: trang tự nhận ra và dịch tiếp phần còn lại
        opts.evaluate("s => chrome.storage.local.set({settings: s})", gem)
        slow = ctx.new_page(); slow.goto("https://example.com/slow")
        sl_id = ext_call("async () => (await chrome.tabs.query({url: 'https://example.com/slow'}))[0].id")
        s0 = stats["slow"]
        ext_call(PG_INJECT, sl_id)
        for _ in range(40):
            if stats["slow"] > s0: break
            time.sleep(0.25)
        time.sleep(1.0)
        try:
            cdp = ctx.new_cdp_session(opts); cdp.send("ServiceWorker.enable"); cdp.send("ServiceWorker.stopAllWorkers"); killed = True
        except Exception as e:
            killed = False; print("  không tắt được service worker qua CDP:", e)
        t0 = time.time()
        try:
            slow.wait_for_function("[...document.querySelectorAll('.philo-vi-block')].filter((v) => v.textContent.startsWith('VI:')).length >= 12", timeout=150000)
        except Exception: pass
        n = slow.evaluate("[...document.querySelectorAll('.philo-vi-block')].filter((v) => v.textContent.startsWith('VI:')).length")
        check("Bài viết: service worker bị tắt giữa chừng thì tự dịch tiếp, đủ 12 đoạn", killed and n == 12, f"tắt={killed}, {n}/12 đoạn sau {time.time() - t0:.0f} s | " + slow.inner_text(".philo-bar-st")[:80])
        slow.close()
        sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=15000)
        # Hết lượt gọi trong ngày: sang model dự phòng ngay (không chờ 50 giây); cả hai cùng hết thì báo rõ, không thử mãi
        opts.evaluate("s => chrome.storage.local.set({settings: s})", {**gem, "geminiModel": "daily-out"})
        n0 = len(stats["auth"]); t0 = time.time()
        r = ext_call("async () => chrome.runtime.sendMessage({type: 'philo:ask', kind: 'page', url: 'https://example.com/article', question: 'Bài nói gì?', history: []})")
        check("Gemini hết lượt trong ngày: sang ngay model dự phòng, vẫn trả lời", bool(r.get("ok")) and stats["auth"][n0:] == ["gem-key@gemini:daily-out", "gem-key@gemini:gemini-flash-lite-latest"] and time.time() - t0 < 8,
              f"{time.time() - t0:.1f} s | " + json.dumps(stats["auth"][n0:]))
        # 0.3.3: đã biết model hết lượt trong ngày thì lần sau dùng thẳng model dự phòng (chip ghi một lý do thống nhất, không gọi thừa)
        n0 = len(stats["auth"])
        r = ext_call("async () => chrome.runtime.sendMessage({type: 'philo:ask', kind: 'page', url: 'https://example.com/article', question: 'Bài nói gì?', history: []})")
        check("Model đã hết lượt trong ngày: lần sau dùng thẳng model dự phòng, không gọi lại model hết lượt", bool(r.get("ok")) and stats["auth"][n0:] == ["gem-key@gemini:gemini-flash-lite-latest"],
              json.dumps(stats["auth"][n0:]))
        opts.evaluate("s => chrome.storage.local.set({settings: s})", {**gem, "geminiKey": "daily-key"})
        n0 = len(stats["auth"]); t0 = time.time()
        r = ext_call("async () => chrome.runtime.sendMessage({type: 'philo:ask', kind: 'page', url: 'https://example.com/article', question: 'Bài nói gì?', history: []})")
        check("Gemini hết lượt cả model dự phòng: báo rõ 'hết lượt gọi miễn phí trong ngày', không chờ lâu", not r.get("ok") and "hết lượt gọi miễn phí trong ngày" in (r.get("error") or "") and len(stats["auth"]) - n0 == 2 and time.time() - t0 < 8,
              f"{time.time() - t0:.1f} s | {len(stats['auth']) - n0} lần gọi | " + (r.get("error") or "")[:90])
        opts.evaluate("s => chrome.storage.local.set({settings: s})", {**gem, "geminiKey": "bad-gem-key"})
        n0 = len(stats["auth"])
        r = ext_call("async () => chrome.runtime.sendMessage({type: 'philo:ask', kind: 'page', url: 'https://example.com/article', question: 'Bài nói gì?', history: []})")
        check("Key Gemini sai (Google trả 400): báo key sai ngay, không thử lại", not r.get("ok") and "Key Google Gemini không đúng" in (r.get("error") or "") and len(stats["auth"]) - n0 == 1,
              f"{len(stats['auth']) - n0} lần gọi | " + (r.get("error") or "")[:80])
        r = ext_call("async () => chrome.runtime.sendMessage({type: 'philo:start', videoId: 'EMPTYTEST', title: 'x', sents: [], position: 0})")
        r2 = ext_call("async () => chrome.runtime.sendMessage({type: 'philo:seek', videoId: 'EMPTYTEST', position: 0})")
        check("Lệnh dịch tới khi trang chưa lấy xong phụ đề: không tạo việc dịch rỗng", not r.get("ok") and r2.get("restart") is True, json.dumps([r, r2], ensure_ascii=False)[:120])
        bad = {**settings, "model": "broken-model"}
        opts.evaluate("s => chrome.storage.local.set({settings: s, modelFallback: null})", bad)
        n0 = len(stats["auth"])
        r = ext_call("async () => chrome.runtime.sendMessage({type: 'philo:ask', kind: 'page', url: 'https://example.com/article', question: 'Bài nói gì?', history: []})")
        fb = ext_call("async () => (await chrome.storage.local.get('modelFallback')).modelFallback")
        check("Model chọn bị lỗi: tự dùng model dự phòng (lite), vẫn trả lời, ghi lại để báo người dùng",
              bool(r.get("ok")) and stats["auth"][n0:n0 + 2] == ["test-key@kyma:broken-model", "test-key@kyma:gemini-3.5-flash-lite"] and fb and fb.get("used") == "gemini-3.5-flash-lite",
              json.dumps(stats["auth"][n0:]) + " | " + json.dumps(fb, ensure_ascii=False)[:120])
        opts.reload(); opts.wait_for_selector("#key", state="attached"); opts.wait_for_timeout(500)
        check("Cài đặt: báo model đã chọn từng bị lỗi", "broken-model" in opts.inner_text("#modelNote"), opts.inner_text("#modelNote")[:100])
        href = opts.get_attribute("#kymaSignup", "href")
        check("Cài đặt: có giới thiệu Kyma và nút đăng ký (link giới thiệu)", opts.is_visible("#kymaSignup") and "Kyma là gì" in opts.inner_text("#pv-kyma") and href.startswith("https://kymaapi.com"), href)
        opts.evaluate("s => chrome.storage.local.set({settings: s})", {**gem, "geminiKey": ""})
        opts.reload(); opts.wait_for_selector("#key", state="attached"); opts.wait_for_timeout(500)
        check("Cài đặt: lưu Gemini thì mở lại vẫn chọn Gemini, hiện ô key Gemini", opts.is_checked("input[name=provider][value=gemini]") and opts.is_visible("#geminiKey") and not opts.is_visible("#key"))
        opts.fill("#geminiKey", "gem-key2"); opts.click("#test")
        deadline = time.time() + 20  # trang tiện ích chặn eval nên không dùng wait_for_function
        while time.time() < deadline and not any(c in (opts.get_attribute("#keyStatus", "class") or "").split() for c in ("ok", "err")):
            time.sleep(0.2)
        n_opt = opts.evaluate("[...document.querySelectorAll('#model option')].map((o) => o.value)")
        check("Cài đặt: Kiểm key Gemini tải danh sách model (bỏ embedding, giọng đọc)", "status ok" in opts.get_attribute("#keyStatus", "class") and "gemini-2.9-pro" in n_opt and not any("embedding" in x or "tts" in x for x in n_opt),
              opts.inner_text("#keyStatus")[:90] + " | " + ", ".join(n_opt))
        opts.check("input[name=provider][value=kyma]")
        check("Cài đặt: đổi về Kyma thì hiện ô key Kyma và model Kyma", opts.is_visible("#key") and not opts.is_visible("#geminiKey") and "gemini-3.5-flash-lite" in opts.evaluate("[...document.querySelectorAll('#model option')].map((o) => o.value)"))
        opts.select_option("#model", "gpt-oss-120b"); opts.click("#save"); opts.wait_for_timeout(400)
        sv = ext_call("async () => (await chrome.storage.local.get('settings')).settings")
        check("Cài đặt: Lưu giữ cả hai key, nhà cung cấp và model của từng nơi", sv.get("provider") == "kyma" and sv.get("model") == "gpt-oss-120b" and sv.get("geminiKey") == "gem-key2" and sv.get("geminiModel") == "gemini-flash-latest", json.dumps({k: sv.get(k) for k in ["provider", "model", "geminiModel"]}))
        opts.evaluate("s => chrome.storage.local.set({settings: s})", settings)

    # ---------- Chi phí ----------
    usage = ext_call("async () => { const k = 'usage:' + new Date().toISOString().slice(0, 7); return (await chrome.storage.local.get(k))[k]; }")
    check("Ghi nhận chi phí theo tháng", usage and usage["usd"] > 0, json.dumps(usage))
    pop = ctx.new_page(); pop.goto(f"chrome-extension://{ext_id}/src/popup.html"); pop.wait_for_timeout(600)
    pop.screenshot(path=str(OUT / "06-popup.png"))
    kr = pop.inner_text("#keyrows")
    check("Popup ở trang không phải video: không hiện nút 'Dịch video này'", not pop.is_visible("#video"))
    check("Popup ghi đủ 4 phím chính", all(x in kr for x in ["Alt+V", "Alt+M", "Alt+P", "Alt+W"]), kr.replace(chr(10), " ")[:90])
    gd = ctx.new_page(); gd.goto(f"chrome-extension://{ext_id}/src/guide.html"); gd.wait_for_timeout(800)
    bad = gd.evaluate("[...document.images].filter((i) => !i.complete || !i.naturalWidth).map((i) => i.src)")
    nrow = gd.locator("#keytable tr").count()
    check("Trang Hướng dẫn: đủ ảnh, bảng phím đọc đúng phím đang đặt", not bad and nrow == 8 and "Alt+W" in gd.inner_text("#keytable"), f"ảnh hỏng {bad}, {nrow - 1} lệnh")

    # ---------- 0.3.4: tiện ích vừa cập nhật, trang YouTube mở từ trước (QA 30/11: kẹt "đang lấy phụ đề…") ----------
    if page.evaluate("document.querySelector('.philo-btn').classList.contains('philo-on')"): page.click(".philo-btn"); page.wait_for_timeout(500)
    # Thanh và bản dịch của bản tiện ích cũ còn sót trên trang: bản mới dọn đi, chỉ còn một thanh
    old = ctx.new_page(); old.goto("https://example.com/oldtab")
    old.evaluate("() => { const b = document.createElement('div'); b.className = 'philo-bar'; b.textContent = 'OLD BAR đang dịch 108/110 đoạn…'; document.body.appendChild(b); const v = document.createElement('div'); v.className = 'philo-vi-block'; v.textContent = 'OLD VI'; document.querySelector('p').after(v); }")
    ext_call(PG_INJECT, ext_call("async () => (await chrome.tabs.query({url: 'https://example.com/oldtab'}))[0].id"))
    try: old.wait_for_function("document.querySelectorAll('.philo-vi-block').length >= 12", timeout=30000)
    except Exception: pass
    nb = old.evaluate("document.querySelectorAll('.philo-bar').length"); txt = old.evaluate("document.body.innerText")
    check("Bài viết còn thanh của bản cũ (vừa cập nhật): bản mới dọn thanh và bản dịch cũ, chỉ còn một thanh", nb == 1 and "OLD BAR" not in txt and "OLD VI" not in txt, f"{nb} thanh | " + old.inner_text(".philo-bar-st")[:60])
    old.close()
    try:
        w = ctx.service_workers[-1]; w.evaluate("() => { setTimeout(() => chrome.runtime.reload(), 100); }")
    except Exception as e: print("  không nạp lại được tiện ích:", e)
    page.wait_for_timeout(2500)
    page.click(".philo-btn"); page.wait_for_timeout(800)
    chip = page.evaluate("[...document.querySelectorAll('.philo-chip')].map((c) => c.style.display !== 'none' ? c.textContent : '').join(' | ')")
    check("Tiện ích vừa cập nhật: bấm VI trên trang mở từ trước thì báo tải lại trang (không kẹt 'đang lấy phụ đề')", "tải lại trang (F5)" in chip and "đang lấy phụ đề" not in chip, chip[:110])
    ctx.close()

srv.shutdown()
shutil.rmtree(tmp, ignore_errors=True)
ok = sum(1 for r in results if r[1])
print(f"\nKẾT QUẢ: {ok}/{len(results)} đạt. Ảnh và nhật ký: {OUT}")
(OUT / "ket-qua.json").write_text(json.dumps([{"kiem": n, "dat": o, "chi_tiet": d} for n, o, d in results], ensure_ascii=False, indent=1), encoding="utf-8")
sys.exit(0 if ok == len(results) else 1)
