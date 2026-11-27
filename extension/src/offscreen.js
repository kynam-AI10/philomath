/* Philomath — trang ẩn (offscreen document) thu âm thanh tab.
   Phát lại ra loa (khi thu, Chrome tắt tiếng tab), cắt đoạn ~5 giây, mỗi đoạn một file đầy đủ header. */
const sessions = new Map(); // tabId → {stream, ctx, rec, timer, t0, stopped}
const CHUNK_MS = 5000;

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target !== 'offscreen') return;
  if (msg.type === 'listen-start') { start(msg.tabId, msg.streamId, msg.testAudioUrl).then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e.message })); return true; }
  if (msg.type === 'listen-stop') { stop(msg.tabId); reply({ ok: true }); }
});

async function start(tabId, streamId, testAudioUrl) {
  stop(tabId);
  let stream;
  const ctx = new AudioContext();
  if (streamId) {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } }, video: false,
    });
    ctx.createMediaStreamSource(stream).connect(ctx.destination); // vẫn nghe được tiếng
  } else if (testAudioUrl) {
    // Chỉ dùng trong bộ kiểm tự động: thu từ một file âm thanh thay cho tab (máy tự động không bấm được tiện ích)
    const a = new Audio(); a.crossOrigin = 'anonymous'; a.src = testAudioUrl; a.loop = true; a.muted = false;
    const src = ctx.createMediaElementSource(a);
    const dest = ctx.createMediaStreamDestination();
    src.connect(dest); src.connect(ctx.destination);
    await a.play();
    stream = dest.stream;
  } else throw new Error('Thiếu mã thu âm tab');
  stream = new MediaStream(stream.getAudioTracks()); // bộ ghi chỉ nhận âm thanh
  const s = { stream, ctx, t0: performance.now(), stopped: false, seq: 0 };
  sessions.set(tabId, s);
  stream.getAudioTracks()[0].addEventListener('ended', () => { stop(tabId); chrome.runtime.sendMessage({ type: 'philo:listen-ended', tabId }); });
  recordNext(tabId);
}

function recordNext(tabId) {
  const s = sessions.get(tabId);
  if (!s || s.stopped) return;
  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  const rec = new MediaRecorder(s.stream, { mimeType: mime, audioBitsPerSecond: 32000 });
  const startSec = (performance.now() - s.t0) / 1000;
  const capturedAt = Date.now();
  const parts = [];
  rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  rec.onstop = async () => {
    recordNext(tabId); // thu đoạn tiếp ngay, không chờ gửi
    const blob = new Blob(parts, { type: mime });
    if (blob.size < 2000) return; // gần như im lặng
    const b64 = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result.split(',')[1]); fr.readAsDataURL(blob); });
    chrome.runtime.sendMessage({ type: 'philo:listen-chunk', tabId, seq: s.seq++, startSec, capturedAt, durSec: CHUNK_MS / 1000, mime, b64 });
  };
  rec.start();
  s.rec = rec;
  s.timer = setTimeout(() => { if (rec.state === 'recording') rec.stop(); }, CHUNK_MS);
}

function stop(tabId) {
  const s = sessions.get(tabId);
  if (!s) return;
  s.stopped = true;
  clearTimeout(s.timer);
  try { if (s.rec && s.rec.state === 'recording') s.rec.stop(); } catch (e) { /* bỏ qua */ }
  s.stream.getTracks().forEach((t) => t.stop());
  s.ctx.close().catch(() => {});
  sessions.delete(tabId);
}
