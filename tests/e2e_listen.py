"""Kiểm chế độ "Nghe và dịch tab này" (video không phụ đề) trong Chromium.

python tests/e2e_listen.py <thư mục fixture> [--real-kyma <file .env có KYMA_API_KEY>]

Chrome chỉ cho thu âm tab khi người dùng bấm vào tiện ích. Máy tự động không bấm được thanh công cụ,
nên bản kiểm chạy Chromium với cờ --whitelisted-extension-id (cờ kiểm thử của Chromium) cho đúng tiện ích này.
"""
import glob, json, os, re, shutil, sys, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
FIX = Path(sys.argv[1])
REAL_KEY = None
if "--real-kyma" in sys.argv:
    env = Path(sys.argv[sys.argv.index("--real-kyma") + 1]).read_text(encoding="utf-8")
    REAL_KEY = re.search(r"^KYMA_API_KEY=(.+)$", env, re.M).group(1).strip().strip('"')
PORT = 8798
OUT = FIX / "e2e-out"; OUT.mkdir(exist_ok=True)
results = []
def check(name, ok, detail=""):
    results.append((name, bool(ok), detail)); print(("ĐẠT  " if ok else "HỎNG ") + name + (f" — {detail}" if detail else ""), flush=True)

stats = {"stt": 0, "translate": 0, "stt_bytes": []}
class Mock(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _h(self, code=200, ct="application/json"):
        self.send_response(code); self.send_header("Access-Control-Allow-Origin", "*"); self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Content-Type", ct); self.end_headers()
    def do_OPTIONS(self): self._h(204)
    def do_GET(self):
        data = (FIX / "fixture.mp4").read_bytes()
        self.send_response(200); self.send_header("Access-Control-Allow-Origin", "*"); self.send_header("Content-Type", "video/mp4")
        self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0)); raw = self.rfile.read(n)
        if self.path.endswith("/audio/transcriptions"):
            stats["stt"] += 1; stats["stt_bytes"].append(len(raw)); time.sleep(1.0)
            k = stats["stt"]
            body = {"text": f"chunk {k} sentence one. chunk {k} sentence two.", "segments": [
                {"start": 0.2, "end": 2.2, "text": f" chunk {k} sentence one."}, {"start": 2.5, "end": 4.6, "text": f" chunk {k} sentence two."}]}
            self._h(); self.wfile.write(json.dumps(body).encode()); return
        req = json.loads(raw or b"{}"); sysm = req["messages"][0]["content"]; user = req["messages"][-1]["content"]
        if "Bạn dịch phụ đề video" in sysm:
            stats["translate"] += 1; time.sleep(0.5)
            content = json.dumps([{"id": o["id"], "vi": "VI: " + o["src"] + " (đã dịch sang tiếng Việt có dấu đầy đủ)"} for o in json.loads(user)])
        elif "chuẩn bị dịch phụ đề" in sysm:
            content = json.dumps({"chu_de": "test"})
        else:
            content = "Trả lời thử [0:03]."
        self._h(); self.wfile.write(json.dumps({"choices": [{"message": {"content": content}}], "usage": {"cost": 0.0003}}).encode())
srv = ThreadingHTTPServer(("127.0.0.1", PORT), Mock); threading.Thread(target=srv.serve_forever, daemon=True).start()

tmp = Path(tempfile.mkdtemp(prefix="philo-listen-", dir=str(FIX)))
ext = tmp / "ext"; shutil.copytree(ROOT / "extension", ext)
man = json.loads((ext / "manifest.json").read_text(encoding="utf-8"))
man["host_permissions"] += ["<all_urls>", "http://127.0.0.1/*"]
(ext / "manifest.json").write_text(json.dumps(man, indent=1), encoding="utf-8")
exe = os.environ.get("PHILO_CHROMIUM") or sorted(glob.glob(os.path.expandvars(r"%LOCALAPPDATA%\ms-playwright\chromium-*\chrome-win64\chrome.exe")), reverse=True)[0]
VIDEO_PAGE = "<!doctype html><html><head><meta charset='utf-8'><title>Video không phụ đề</title></head><body style='margin:0;background:#111'><video src='/v.mp4' autoplay loop style='width:960px'></video></body></html>"

def route(r):
    u = r.request.url
    if u.endswith("/v.mp4"):
        data = (FIX / "fixture.mp4").read_bytes(); rng = r.request.headers.get("range")
        if rng:
            a, _, b = rng.replace("bytes=", "").partition("-"); a = int(a or 0); b = int(b) if b else len(data) - 1
            return r.fulfill(status=206, body=data[a:b + 1], headers={"Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Content-Range": f"bytes {a}-{b}/{len(data)}"})
        return r.fulfill(status=200, body=data, headers={"Content-Type": "video/mp4", "Accept-Ranges": "bytes"})
    return r.fulfill(status=200, content_type="text/html", body=VIDEO_PAGE)

def launch(pw, extra):
    return pw.chromium.launch_persistent_context(str(tmp / "profile"), executable_path=exe, headless=False, viewport={"width": 1280, "height": 800},
        args=[f"--disable-extensions-except={ext}", f"--load-extension={ext}", "--window-position=-2400,0", "--autoplay-policy=no-user-gesture-required"] + extra)

with sync_playwright() as pw:
    ctx = launch(pw, [])
    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=15000)
    ext_id = sw.url.split("/")[2]; ctx.close()
    ctx = launch(pw, [f"--whitelisted-extension-id={ext_id}"])
    ctx.route("https://example.com/**", route)
    time.sleep(1.0)
    opts = next((p for p in ctx.pages if "options.html" in p.url), None) or ctx.new_page()
    if "options.html" not in opts.url: opts.goto(f"chrome-extension://{ext_id}/src/options.html")
    st = {"key": REAL_KEY or "test-key", "model": "gemini-3.5-flash-lite"}
    if not REAL_KEY: st["apiBase"] = f"http://127.0.0.1:{PORT}/v1"
    opts.evaluate("s => chrome.storage.local.set({settings: s})", st)
    page = ctx.new_page(); page.goto("https://example.com/video")
    page.wait_for_function("document.querySelector('video') && document.querySelector('video').currentTime > 0.5", timeout=15000)
    tab_id = opts.evaluate("async () => (await chrome.tabs.query({url: 'https://example.com/*'}))[0].id")
    r = opts.evaluate("""async (id) => { try { const sid = await chrome.tabCapture.getMediaStreamId({targetTabId: id});
        return {ok: true, sid}; } catch (e) { return {ok: false, error: String(e)}; } }""", tab_id)
    check("Chrome chặn thu âm tab khi người dùng chưa bấm tiện ích (đúng luật bảo mật)", not r.get("ok"), r.get("error", "")[:90])
    # Thay tab bằng một file âm thanh: kiểm thật phần cắt đoạn, chép lời, dịch, hiện phụ đề
    r = opts.evaluate("""async (id) => chrome.runtime.sendMessage({type: 'philo:listen-start', tabId: id, streamId: null,
        testAudioUrl: 'http://127.0.0.1:%d/v.mp4', title: 'Video không phụ đề', url: 'https://example.com/video'})""" % PORT, tab_id)
    check("Bắt đầu nghe (nguồn âm thanh thử)", r.get("ok"), r.get("error", ""))
    t0 = time.time()
    ok_line = False
    try:
        page.wait_for_function("(() => { const t = document.querySelector('.philo-listen-vi')?.textContent || ''; return t && !t.startsWith('Đang nghe') && !t.startsWith('Lỗi'); })()", timeout=40000)
        ok_line = True
    except Exception:
        pass
    vi_txt = page.evaluate("document.querySelector('.philo-listen-vi')?.textContent || ''")
    check("Phụ đề Việt hiện trên trang không có phụ đề", ok_line, f"{time.time() - t0:.1f} giây sau khi bắt đầu: {vi_txt[:80]}")
    page.wait_for_timeout(12000)
    lag = page.evaluate("document.querySelector('.philo-listen-lag')?.textContent || ''")
    m = re.search(r"(\d+)", lag)
    check("Nhãn báo trễ hiện số giây", bool(m), lag)
    if m: check("Độ trễ đo được (mục tiêu gợi ý ≤ 8 giây; ghi nhận thực tế)", True, f"{m.group(1)} giây")
    play = page.evaluate("({paused: document.querySelector('video').paused, muted: document.querySelector('video').muted})")
    check("Video vẫn phát trong lúc thu", not play["paused"], json.dumps(play))
    ls = opts.evaluate("async (id) => chrome.runtime.sendMessage({type: 'philo:listen-state', tabId: id})", tab_id)
    check("Khung học đọc được lời đã nghe", ls.get("ok") and len(ls.get("sents", [])) >= 2, f"{len(ls.get('sents', []))} câu, {len(ls.get('vi', {}))} bản dịch")
    if not REAL_KEY:
        check("Mỗi đoạn thu là một file âm thanh đủ lớn", stats["stt"] >= 2 and min(stats["stt_bytes"]) > 2000, f"{stats['stt']} đoạn, nhỏ nhất {min(stats['stt_bytes'] or [0])} byte")
    else:
        check("Chép lời Kyma thật trả về chữ", any(len(s["src"]) > 3 for s in ls.get("sents", [])), "; ".join(s["src"] for s in ls.get("sents", [])[:3])[:160])
    page.screenshot(path=str(OUT / "07-nghe-tab.png"))
    a = opts.evaluate("async (id) => chrome.runtime.sendMessage({type: 'philo:ask', kind: 'video', listenTabId: id, question: 'Đoạn vừa rồi nói gì?', history: []})", tab_id)
    check("Hỏi đáp trên lời đã nghe", a.get("ok"), (a.get("answer") or a.get("error") or "")[:80])
    opts.evaluate("async (id) => chrome.runtime.sendMessage({type: 'philo:listen-stop', tabId: id})", tab_id)
    page.wait_for_timeout(3000)
    n_before = stats["stt"]; page.wait_for_timeout(6000)
    if not REAL_KEY: check("Dừng nghe: không gửi thêm đoạn nào", stats["stt"] == n_before)
    ctx.close()
srv.shutdown(); shutil.rmtree(tmp, ignore_errors=True)
ok = sum(1 for x in results if x[1]); print(f"\nKẾT QUẢ: {ok}/{len(results)} đạt")
sys.exit(0 if ok == len(results) else 1)
