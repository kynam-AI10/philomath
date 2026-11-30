/* Philomath — content script trên YouTube (world ISOLATED).
   Nút VI trên trình phát, lớp phụ đề Việt, nhật ký độ trễ, lồng tiếng, trả lời side panel. */
(() => {
  if (window.__philoIso) return;
  window.__philoIso = true;
  const C = globalThis.PhiloCore;
  const TAG = 'philomath';

  /* ---------- Nói chuyện với script trong trang (world MAIN) ---------- */
  let reqSeq = 0;
  const waiters = new Map();
  const ttListeners = new Set();
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source !== window || !d || d.source !== TAG + '-main') return;
    if (d.type === 'timedtext') ttListeners.forEach((fn) => fn(d));
    if (d.reqId && waiters.has(d.reqId)) { waiters.get(d.reqId)(d); waiters.delete(d.reqId); }
  });
  function askMain(type, extra = {}, timeout = 4000) {
    const reqId = ++reqSeq;
    return new Promise((resolve) => {
      waiters.set(reqId, resolve);
      window.postMessage({ source: TAG + '-iso', type, reqId, ...extra }, '*');
      setTimeout(() => { if (waiters.has(reqId)) { waiters.delete(reqId); resolve(null); } }, timeout);
    });
  }
  // Giữ gói phụ đề tiếng Anh gần nhất trình phát đã tải (kể cả trước khi bấm nút)
  const captured = new Map(); // videoId → {url, text}
  ttListeners.add((d) => {
    try {
      const u = new URL(d.url, location.origin);
      const v = u.searchParams.get('v');
      const lang = u.searchParams.get('lang') || '';
      if (!v || u.searchParams.get('tlang') || !lang.startsWith('en') || !d.text) return;
      const prev = captured.get(v);
      // Ưu tiên phụ đề làm tay hơn tự động (kind=asr)
      if (prev && !prev.asr && u.searchParams.get('kind') === 'asr') return;
      captured.set(v, { url: d.url, text: d.text, asr: u.searchParams.get('kind') === 'asr', json3: u.searchParams.get('fmt') === 'json3' });
    } catch (e) { /* bỏ qua */ }
  });

  /* ---------- Trạng thái ---------- */
  let settings = {};
  let st = null; // trạng thái của video đang mở
  const video = () => document.querySelector('#movie_player video, video.html5-main-video');
  const player = () => document.getElementById('movie_player');
  const currentVideoId = () => new URL(location.href).searchParams.get('v');

  async function loadSettings() {
    const { settings: s } = await chrome.storage.local.get('settings');
    settings = { display: 'bilingual', fontSize: 26, dub: false, dubSource: 'auto', duck: 0.15, ...(s || {}) };
    applyStyle();
  }
  chrome.storage.onChanged.addListener((ch) => {
    if (ch.settings) {
      const wasDub = settings.dub;
      settings = { ...settings, ...(ch.settings.newValue || {}) };
      applyStyle();
      if (st && wasDub !== settings.dub) settings.dub ? dubOn() : dubOff();
      if (dub.on) dub.voice = viVoice(); // đổi giọng trong Cài đặt
    }
  });

  /* ---------- Giao diện trên trình phát ---------- */
  let btn, overlay, chip, toastEl;
  function ensureUI() {
    const p = player();
    if (!p) return false;
    if (!overlay || !p.contains(overlay)) {
      overlay = document.createElement('div');
      overlay.className = 'philo-overlay';
      overlay.innerHTML = '<div class="philo-en"></div><div class="philo-vi"></div>';
      p.appendChild(overlay);
      chip = document.createElement('div');
      chip.className = 'philo-chip';
      p.appendChild(chip);
      applyStyle();
      try { new ResizeObserver(() => applyStyle()).observe(p); } catch (e) { /* bỏ qua */ }
    }
    const controls = p.querySelector('.ytp-right-controls');
    if (controls && (!btn || !controls.contains(btn))) {
      btn = document.createElement('button');
      btn.className = 'ytp-button philo-btn';
      btn.textContent = 'VI';
      updateBtnTitle();
      btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
      const cc = controls.querySelector('.ytp-subtitles-button');
      if (cc && cc.parentElement) cc.parentElement.insertBefore(btn, cc); else controls.prepend(btn);
    }
    return true;
  }
  function applyStyle() {
    // Chữ to theo khung phát (toàn màn hình, màn lớn), không nhỏ hơn cỡ đã chọn
    const h = player()?.clientHeight || 540;
    const size = Math.round((settings.fontSize || 26) * Math.max(1, h / 620));
    if (overlay) overlay.style.setProperty('--philo-size', size + 'px');
    document.documentElement.classList.toggle('philo-bilingual', settings.display === 'bilingual');
  }
  function setChip(text, hideAfter) {
    if (!chip) return;
    chip.textContent = text;
    chip.style.display = text ? 'block' : 'none';
    clearTimeout(chip._t);
    if (hideAfter) chip._t = setTimeout(() => { chip.style.display = 'none'; }, hideAfter);
  }
  function toast(text, ms = 6000) {
    if (!toastEl) { toastEl = document.createElement('div'); toastEl.className = 'philo-toast'; document.body.appendChild(toastEl); }
    delete toastEl.dataset.help;
    if (Array.isArray(text)) {
      // Bảng phím: dựng bằng thẻ (YouTube chặn innerHTML), mỗi dòng "phím  việc"
      toastEl.replaceChildren(...text.map((x) => {
        const d = document.createElement('div');
        if (Array.isArray(x)) { const b = document.createElement('b'); b.textContent = x[0] + ' '; d.append(b, x[1]); } else d.textContent = x;
        return d;
      }));
    } else toastEl.textContent = text;
    toastEl.style.display = 'block';
    clearTimeout(toastEl._t);
    toastEl._t = setTimeout(() => { toastEl.style.display = 'none'; }, ms);
  }

  /* ---------- Bắt đầu / dừng ---------- */
  // Tiện ích vừa được cập nhật / nạp lại: code cũ trên trang này mất liên lạc với tiện ích (QA 30/11: kẹt "đang lấy phụ đề…")
  function orphaned() { try { return !chrome.runtime?.id; } catch (e) { return true; } }
  async function toggle() {
    if (orphaned()) {
      btn?.classList.remove('philo-on');
      setChip('Philomath vừa được cập nhật: tải lại trang (F5) để dùng tiếp.', 9000);
      toast('Philomath vừa được cập nhật. Tải lại trang (F5) để dùng tiếp.', 9000);
      return;
    }
    if (st && st.active) return stop();
    return start();
  }

  async function getEnglishCaptions(videoId) {
    if (captured.get(videoId)?.text) return captured.get(videoId);
    const info = await askMain('get-tracks');
    const en = (info?.tracks || []).filter((t) => t.lang.startsWith('en'));
    if (!en.length) return { none: true, info };
    // Nhờ trình phát tải phụ đề tiếng Anh; không được thì bấm nút CC
    const r = await askMain('load-english');
    if (!r?.ok) {
      const cc = player()?.querySelector('.ytp-subtitles-button');
      if (cc && cc.getAttribute('aria-pressed') !== 'true') cc.click();
    }
    for (let i = 0; i < 40; i++) {
      await new Promise((res) => setTimeout(res, 250));
      if (captured.get(videoId)?.text) return captured.get(videoId);
    }
    return { failed: true, info };
  }

  function parseCaptions(cap) {
    let j = null;
    try { j = JSON.parse(cap.text); } catch (e) { j = null; }
    if (j && j.events) return C.groupSentences(C.json3ToWords(j));
    // srv3 / XML: <p t="ms" d="ms">…</p> hoặc <text start="s" dur="s">
    const doc = new DOMParser().parseFromString(cap.text, 'text/xml');
    const events = [];
    doc.querySelectorAll('p').forEach((p) => {
      const segs = [...p.querySelectorAll('s')];
      events.push({ tStartMs: +p.getAttribute('t'), dDurationMs: +p.getAttribute('d'),
        segs: segs.length ? segs.map((s) => ({ utf8: s.textContent + ' ', tOffsetMs: +(s.getAttribute('t') || 0) })) : [{ utf8: p.textContent }] });
    });
    doc.querySelectorAll('text').forEach((t) => events.push({ tStartMs: +t.getAttribute('start') * 1000, dDurationMs: +t.getAttribute('dur') * 1000, segs: [{ utf8: t.textContent }] }));
    return C.groupSentences(C.json3ToWords({ events }));
  }

  let startGen = 0; // mỗi lần bấm VI một số lượt mới: lượt cũ (đã tắt, hoặc bấm lại) tự bỏ sau mỗi bước chờ
  async function start() {
    const videoId = currentVideoId();
    if (!videoId || !ensureUI()) return;
    const gen = ++startGen;
    const live = () => st && st.active && st.videoId === videoId && gen === startGen;
    if (!C.hasChatKey(settings) && !C.hasChatKey((await chrome.storage.local.get('settings')).settings)) {
      toast(`Philomath chưa có key ${C.chatProviderName(settings)}. Bấm biểu tượng Philomath → Cài đặt để dán key.`);
      chrome.runtime.sendMessage({ type: 'philo:open-options' }).catch(() => {});
      return;
    }
    st = { videoId, active: true, sents: [], vi: {}, viAt: {}, idx: -1, title: '', log: [], lastSeekAt: -1e9, shown: new Set(), done: 0, total: 0, cost: 0 };
    btn?.classList.add('philo-on');
    document.documentElement.classList.add('philo-active');
    setChip('Philomath: đang lấy phụ đề tiếng Anh…');
    // Đã có bản lưu (kể cả sau "Dịch lại"): dùng danh sách câu đã lưu, không phải chờ trình phát tải lại phụ đề
    const saved = (await chrome.runtime.sendMessage({ type: 'philo:record', videoId }).catch(() => null))?.rec;
    if (!live()) return;
    const cap = saved?.sents?.length ? { saved: true } : await getEnglishCaptions(videoId);
    if (!live()) return;
    if (!cap || cap.none || cap.failed) {
      stop(true);
      toast(cap?.none
        ? 'Video này không có phụ đề tiếng Anh. Bấm biểu tượng Philomath trên thanh công cụ → "Nghe và dịch tab này".'
        : 'Chưa lấy được phụ đề. Thử bật CC (phụ đề) của YouTube rồi bấm VI lần nữa.', 9000);
      return;
    }
    const info = await askMain('get-tracks');
    if (!live()) return;
    st.title = info?.title || saved?.title || document.title.replace(/ - YouTube$/, '');
    st.sents = cap.saved ? saved.sents : parseCaptions(cap);
    if (!st.sents.length) { stop(true); toast('Phụ đề trống. Thử bật CC rồi bấm VI lần nữa.'); return; }
    st.total = st.sents.length;
    const words = C.countWords(st.sents);
    const est = settings.provider === 'gemini' ? null : C.estimateUsd(words, settings.model || C.DEFAULT_MODEL);
    st.startedAt = performance.now();
    st.startedVideoTime = video()?.currentTime || 0;
    setChip(`Philomath: đang dịch ${st.total} câu${est != null ? ` · ước tính ~${est.toFixed(3)} USD` : ''}`);
    const r = await chrome.runtime.sendMessage({ type: 'philo:start', videoId, title: st.title, sents: st.sents, position: video()?.currentTime || 0 });
    if (!live()) {
      // Đã tắt VI trong lúc service worker đang tạo lượt dịch (lệnh dừng tới trước khi có lượt): dừng lại, không dịch ngầm
      if (!(st && st.active && st.videoId === videoId)) chrome.runtime.sendMessage({ type: 'philo:stop', videoId }).catch(() => {});
      return;
    }
    // Luôn dùng danh sách câu của bản dịch đã lưu (bản cũ có thể gom câu khác bản này)
    if (r && r.sents && r.sents.length) { st.sents = r.sents; st.total = r.sents.length; }
    st.started = true;
    if (r && !r.ok) { toast('Philomath: ' + (r.error || 'lỗi')); }
    else keysTip();
    if (settings.dub) dubOn();
    startLoop();
  }

  // Lần đầu bật VI: cho biết có phím tắt (chỉ hiện một lần)
  async function keysTip() {
    if ((await chrome.storage.local.get('keysTipShown')).keysTipShown) return;
    chrome.storage.local.set({ keysTipShown: true });
    await loadShortcuts();
    toast(`Mẹo: bấm H để xem phím tắt của Philomath (A/D câu trước/sau, S nghe lại, G lưu câu…).${scuts.translate ? ` Bấm ${scuts.translate} để bật/tắt VI.` : ''}`, 9000);
  }

  function stop(silent) {
    if (st) chrome.runtime.sendMessage({ type: 'philo:stop', videoId: st.videoId }).catch(() => {});
    dubOff();
    st = st ? { ...st, active: false } : null;
    btn?.classList.remove('philo-on');
    document.documentElement.classList.remove('philo-active');
    if (overlay) overlay.style.display = 'none';
    if (!silent) setChip('Philomath: đã tắt', 2000); else setChip('');
  }

  /* ---------- Nhận bản dịch ---------- */
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg.type === 'philo:batch' && st && msg.videoId === st.videoId) {
      for (const it of msg.items) {
        const had = st.vi[it.id];
        st.vi[it.id] = it.vi;
        if (!had) st.viAt[it.id] = video()?.currentTime ?? 0; // thời điểm (theo video) bản dịch tới
        // Câu đang hiện mà bản dịch tới muộn: ghi độ trễ lúc bản dịch tới
        if (!had && st.idx >= 0 && st.sents[st.idx]?.id === it.id) logShown(st.sents[st.idx]);
      }
      st.done = msg.done; st.total = msg.total || st.total; st.cost = msg.cost ?? st.cost;
      if ('fallback' in msg) st.fbNote = msg.fallback || ''; // model đang chọn hết lượt / lỗi: chip ghi đang dịch bằng model nào
      if (msg.items.length && !st.fatal) st.note = ''; // dịch tiếp được rồi: bỏ dòng báo chờ / lỗi trên chip
      st.lastBatchAt = performance.now();
      if (st.firstAt == null && msg.items.length) {
        st.firstAt = performance.now();
        st.firstSec = (st.firstAt - st.startedAt) / 1000;
      }
      updateChip();
      if (settings.dub && dubKyma()) prefetchTts();
    }
    if (msg.type === 'philo:status' && st && msg.videoId === st.videoId) {
      // Chip giữ dòng báo (đang chờ / lỗi) cho tới khi dịch tiếp được, không để người dùng thấy đứng yên mà không rõ vì sao
      // Lỗi chí mạng (key, hết tiền, hết lượt trong ngày) giữ nguyên trên chip, lô khác về sau không xóa được
      if (msg.state === 'wait' && !st.fatal) { st.note = `${msg.name || 'Nhà cung cấp AI'} đang giới hạn số lần gọi, chờ ${msg.sec} giây`; updateChip(); }
      if (msg.state === 'error') {
        toast('Philomath: ' + msg.error, msg.fatal ? 20000 : 8000);
        if (msg.fatal) st.fatal = true;
        if (msg.fatal || !st.fatal) st.note = msg.fatal ? `đã dừng: ${msg.error} Sửa xong thì tắt rồi bật VI.` : 'gặp lỗi, đang thử lại';
        updateChip();
      }
      if (msg.state === 'skipped') { st.skipped = msg.skipped; if (!st.fatal) st.note = ''; updateChip(); }
      if (msg.state === 'done') {
        st.finished = true;
        st.done = msg.done; st.cost = msg.cost ?? st.cost;
        const costTxt = settings.provider === 'gemini' ? 'Google Gemini, không tính phí ở đây' : `${(st.cost || 0).toFixed(4)} USD`;
        if (msg.missing) { st.skipped = msg.missing; if (!st.fatal) st.note = ''; updateChip(); }
        else setChip(`Philomath: đã dịch xong ${msg.total} câu · ${costTxt}${st.fbNote ? ' · ' + st.fbNote : ''}`, st.fbNote ? 9000 : 5000);
      }
    }
    if (msg.type === 'philo:get-state') {
      reply(st ? { ok: true, kind: 'video', videoId: st.videoId, title: st.title, sents: st.sents, vi: st.vi, active: st.active,
        currentTime: video()?.currentTime || 0, done: st.done, total: st.total, cost: st.cost, firstSec: st.firstSec, log: st.log }
        : { ok: true, kind: 'video', videoId: currentVideoId(), active: false });
      return;
    }
    if (msg.type === 'philo:seek-to') { const v = video(); if (v) { v.currentTime = msg.time; v.play?.(); } reply({ ok: true }); return; }
    if (msg.type === 'philo:toggle') { toggle().then(() => reply({ ok: true, active: !!st?.active })); return true; }
    // Sau "Dịch lại": luôn bật lại VI, kể cả khi trước đó đang tắt
    if (msg.type === 'philo:restart') { if (st?.active) stop(true); start().then(() => reply({ ok: true, active: !!st?.active })); return true; }
    // Phím tắt của trình duyệt (Alt+S, Alt+R): dùng chung việc với phím trên trang
    if (msg.type === 'philo:mode') { toggleMode(); reply({ ok: true }); return; }
    if (msg.type === 'philo:repeat') { keyAct('replay'); reply({ ok: true }); return; }
    if (msg.type === 'philo:time') { reply({ t: video()?.currentTime || 0, idx: st?.idx ?? -1 }); return; }
  });

  // Hơn 20 giây không có câu dịch mới mà chưa xong, chưa có câu báo nào khác: AI đang trả lời chậm (QA 30/11: đứng 0% hơn 3 phút không nói gì)
  function isSlow() {
    if (!st || !st.active || !st.started || st.note || st.fatal || st.finished || (st.total && st.done >= st.total)) return false;
    return performance.now() - (st.lastBatchAt ?? st.startedAt ?? performance.now()) > (settings.slowNoteMs || 20000);
  }
  setInterval(() => { if (st?.active && st.started && isSlow() !== !!st.slowShown) updateChip(); }, 2000);

  function updateChip() {
    if (!st || !st.active) return;
    const v = video();
    const doneIds = new Set(Object.keys(st.vi).map(Number));
    const ahead = C.bufferAhead(st.sents, doneIds, v?.currentTime || 0);
    if (st.total && st.done >= st.total) return;
    const pct = st.total ? Math.floor((st.done / st.total) * 100) : 0;
    st.slowShown = isSlow();
    const extra = [st.note, st.slowShown ? 'AI trả lời chậm, Philomath vẫn đang chờ' : '', st.fbNote,st.skipped ? `${st.skipped} câu chưa dịch được, tắt rồi bật VI để thử lại` : ''].filter(Boolean).join(' · ');
    setChip(`Philomath: ${pct}% · đi trước ${C.fmtTime(ahead)}${extra ? ' · ' + extra : ''}`);
  }

  /* ---------- Phím tắt trên trang YouTube (khi đang bật VI) ----------
     Theo cách các công cụ học ngoại ngữ hay dùng (Language Reactor: A/S/D; Trancy: tự dừng, lặp câu, cỡ chữ),
     chỉ dùng phím YouTube không dùng; không chạy khi đang gõ chữ hoặc khi giữ Ctrl/Alt/Cmd. */
  // Bắt theo vị trí phím (e.code): đang bật Caps Lock, bộ gõ tiếng Việt hay bàn phím kiểu khác vẫn đúng phím
  const KEYS = { KeyA: 'prev', KeyS: 'replay', KeyD: 'next', KeyQ: 'autopause', KeyR: 'loop', KeyE: 'hidevi', BracketLeft: 'smaller', BracketRight: 'bigger', KeyX: 'copy', KeyG: 'note', KeyH: 'help' };
  const KEY_HELP = [
    ['A / D', 'câu trước / câu sau'], ['S', 'nghe lại câu đang nói'], ['Q', 'tự dừng cuối mỗi câu (bật/tắt)'],
    ['R', 'lặp mãi câu đang nói (bật/tắt)'], ['E', 'ẩn/hiện bản Việt (tự nghe trước rồi xem)'],
    ['[ / ]', 'chữ phụ đề nhỏ / to'], ['X', 'chép câu (Anh + Việt)'], ['G', 'lưu câu vào ghi chú'], ['H', 'xem bảng phím này'],
  ];
  // Phím Alt… đang đặt (người dùng có thể đã đổi ở trang phím tắt của trình duyệt)
  let scuts = {};
  const loadShortcuts = () => chrome.runtime.sendMessage({ type: 'philo:shortcuts' }).then((r) => { scuts = r?.keys || {}; updateBtnTitle(); }).catch(() => {});
  function updateBtnTitle() {
    if (!btn) return;
    const k = scuts.translate ? ` (${scuts.translate})` : '';
    btn.title = `Philomath: bật/tắt phụ đề Việt${k}`;
    btn.setAttribute('aria-label', `Philomath: bật/tắt phụ đề Việt${k}`);
  }
  function helpRows() {
    const g = (name, what) => [scuts[name] || '(chưa đặt)', what];
    return ['Phím tắt Philomath trên YouTube (khi đang bật VI):', ...KEY_HELP,
      'Ở mọi trang:', g('translate', 'bật/tắt VI'), g('mode', 'song ngữ / chỉ tiếng Việt'), g('panel', 'mở khung học'), g('selection', 'dịch đoạn chữ đang bôi đen'),
      'Đổi phím hoặc xem hướng dẫn có hình: bấm biểu tượng Philomath trên thanh công cụ.'];
  }
  window.addEventListener('keydown', (e) => {
    if (!st?.active || !st.sents.length || settings.singleKeys === false || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing) return;
    const el = e.composedPath?.()[0] || e.target;
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || ''))) return;
    const act = KEYS[e.code];
    if (!act) return;
    e.preventDefault(); e.stopPropagation();
    keyAct(act);
  }, true);

  // Câu đang nói: câu cuối cùng đã bắt đầu (không tính khoảng giữ thêm sau câu)
  function curIdx(t) {
    const ss = st?.sents || [];
    let i = -1;
    for (let k = 0; k < ss.length && ss[k].start <= t + 0.05; k++) i = k;
    return i;
  }
  function seekSent(i) {
    const v = video();
    if (!v || !st.sents.length) return;
    i = Math.max(0, Math.min(st.sents.length - 1, i));
    st.apDone = null; // nghe lại / sang câu khác: tự dừng lại ở cuối câu đó
    if (st.loopId != null) st.loopId = st.sents[i].id; // đang lặp: lặp câu mới
    v.currentTime = st.sents[i].start;
    v.play?.();
  }
  function toggleMode() {
    chrome.storage.local.get('settings').then(({ settings: cur }) => {
      const display = (cur?.display || settings.display) === 'vi' ? 'bilingual' : 'vi';
      chrome.storage.local.set({ settings: { ...(cur || {}), display } });
      settings.display = display; applyStyle();
      setChip(display === 'vi' ? 'Philomath: chỉ tiếng Việt' : 'Philomath: song ngữ', 1500);
    });
  }
  function keyAct(act) {
    const v = video();
    if (!v) return;
    const t = v.currentTime;
    const i = curIdx(t);
    const s = st?.sents?.[i];
    if (act === 'replay') {
      if (!st?.sents?.length) { v.currentTime = Math.max(0, t - 5); return; }
      return seekSent(i > 0 && t - s.start < 1 ? i - 1 : Math.max(0, i));
    }
    if (!st?.active) return;
    if (act === 'prev') return seekSent(i - 1);
    if (act === 'next') return seekSent(i + 1);
    if (act === 'autopause') {
      st.autoPause = !st.autoPause; st.apDone = s && t >= s.end - 0.3 ? s.id : null;
      return setChip(st.autoPause ? 'Philomath: tự dừng cuối mỗi câu (S nghe lại, K nghe tiếp)' : 'Philomath: tắt tự dừng', 2500);
    }
    if (act === 'loop') {
      st.loopId = st.loopId == null && s ? s.id : null;
      return setChip(st.loopId != null ? 'Philomath: đang lặp câu này (R để tắt)' : 'Philomath: tắt lặp câu', 2000);
    }
    if (act === 'hidevi') {
      const on = document.documentElement.classList.toggle('philo-hide-vi');
      return setChip(on ? 'Philomath: ẩn bản Việt (E để hiện)' : 'Philomath: hiện bản Việt', 1500);
    }
    if (act === 'smaller' || act === 'bigger') {
      chrome.storage.local.get('settings').then(({ settings: cur }) => {
        const fontSize = Math.max(14, Math.min(60, (cur?.fontSize || settings.fontSize || 26) + (act === 'bigger' ? 2 : -2)));
        chrome.storage.local.set({ settings: { ...(cur || {}), fontSize } });
        settings.fontSize = fontSize; applyStyle();
        setChip(`Philomath: cỡ chữ ${fontSize} px`, 1500);
      });
      return;
    }
    if (!s) return;
    // Câu vừa hiện chưa tới 1 giây: người dùng thường đang muốn lấy câu trước (bấm không kịp)
    const p = i > 0 && t - s.start < 1 ? st.sents[i - 1] : s;
    const vi = st.vi[p.id] || '';
    if (act === 'copy') {
      const txt = p.src + (vi ? String.fromCharCode(10) + vi : '');
      navigator.clipboard.writeText(txt).then(() => setChip('Philomath: đã chép câu', 1500), () => setChip('Philomath: không chép được, bấm vào trang rồi thử lại', 2500));
      return;
    }
    if (act === 'note') {
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      chrome.storage.local.set({ ['note:' + id]: { id, createdAt: Date.now(), kind: 'video', title: st.title, videoId: st.videoId, url: location.href, type: 'line', text: vi || p.src, en: p.src, time: p.start } })
        .then(() => setChip('Philomath: đã lưu câu vào ghi chú (xem ở khung học)', 2000));
      return;
    }
    if (act === 'help') {
      // Bấm H lần nữa khi bảng phím đang mở: đóng bảng
      if (toastEl?.style.display === 'block' && toastEl.dataset.help) { toastEl.style.display = 'none'; clearTimeout(toastEl._t); return; }
      loadShortcuts().then(() => { toast(helpRows(), 16000); toastEl.dataset.help = '1'; });
      return;
    }
  }
  // Mỗi khung hình: tự dừng cuối câu, lặp câu
  function learnTick(v, t) {
    if (!st?.active || v.paused || v.seeking) return;
    if (st.loopId != null) {
      const ls = st.sents.find((x) => x.id === st.loopId);
      if (!ls || t < ls.start - 1.5 || t > ls.end + 1.5) { st.loopId = null; setChip('Philomath: tắt lặp câu (đã tua đi chỗ khác)', 2000); }
      else if (t >= ls.end - 0.05) { v.currentTime = ls.start; return; }
    }
    if (st.autoPause) {
      const s = st.sents[curIdx(t)];
      if (s && st.apDone !== s.id && t >= s.end - 0.12) { st.apDone = s.id; v.pause(); }
    }
  }

  /* ---------- Vòng hiển thị theo khung hình ---------- */
  let loopOn = false, lastTick = 0;
  // Vòng dự phòng: trình duyệt có thể ngừng gọi theo khung hình (tab bị che, cửa sổ thu nhỏ, vừa tua)
  setInterval(() => { if (st?.active && performance.now() - lastTick > 250) { lastTick = performance.now(); render(); } }, 200);
  function startLoop() {
    if (loopOn) return;
    loopOn = true;
    const v = video();
    const tick = () => {
      if (!st || !st.active) { loopOn = false; return; }
      lastTick = performance.now();
      render();
      const vv = video();
      if (vv && vv.requestVideoFrameCallback && !vv.paused) vv.requestVideoFrameCallback(tick);
      else requestAnimationFrame(tick);
    };
    tick();
    if (v && !v.__philoHooked) {
      v.__philoHooked = true;
      v.addEventListener('seeking', () => { if (st) { st.lastSeekAt = v.currentTime; st.seekWall = performance.now(); dubCancel(); } });
      v.addEventListener('seeked', () => { if (st?.active) chrome.runtime.sendMessage({ type: 'philo:seek', videoId: st.videoId, position: v.currentTime }).then(maybeRestart).catch(() => {}); });
      v.addEventListener('pause', () => { dubCancel(); unduck(); });
      v.addEventListener('play', () => { if (st?.active && settings.dub) speakCurrent(true); });
      v.addEventListener('ratechange', () => {});
    }
  }

  function render() {
    const v = video();
    if (!v || !overlay) return;
    const t = v.currentTime;
    learnTick(v, t);
    const i = C.findAt(st.sents, t);
    if (i !== st.idx) {
      st.idx = i;
      if (i >= 0 && st.vi[st.sents[i].id]) logShown(st.sents[i]);
      if (i >= 0 && settings.dub) onSentenceChange(i);
    }
    if (i < 0) { overlay.style.display = 'none'; return; }
    const s = st.sents[i];
    const vi = st.vi[s.id];
    // Câu dài hơn khoảng 2 dòng: chia làm 2–3 phần hiện nối tiếp, theo thời gian đã trôi trong câu
    let en = s.src, viTxt = vi;
    if (vi) {
      // Bản dịch tới khi câu đang hiện dở: chia trong thời gian còn lại (không bỏ qua phần đầu)
      const at = st.viAt[s.id];
      const t0 = at != null && at > s.start && at < s.end ? at : s.start;
      if (st.cue?.id !== s.id || st.cue.vi !== vi || st.cue.t0 !== t0 || st.cue.end !== s.end) {
        st.cue = { id: s.id, vi, t0, end: s.end, parts: C.splitCue(vi, s.src, { dur: s.end - t0 }) };
      }
      const parts = st.cue.parts;
      if (parts.length > 1) {
        const f = (t - t0) / Math.max(0.1, s.end - t0);
        const p = parts.find((x) => f < x.to) || parts[parts.length - 1];
        en = p.src; viTxt = p.vi;
      }
    }
    overlay.style.display = 'block';
    overlay.querySelector('.philo-en').textContent = en;
    overlay.querySelector('.philo-vi').textContent = viTxt || '…';
    overlay.classList.toggle('philo-pending', !vi);
  }

  function logShown(s) {
    if (!st || st.shown.has(s.id)) return;
    st.shown.add(s.id);
    const t = video()?.currentTime || 0;
    const afterSeek = performance.now() - (st.seekWall || -1e9) < 10000;
    // Câu "chờ dịch": bản dịch tới sau khi câu đã bắt đầu (câu đầu tiên, hoặc vừa tua tới chỗ chưa dịch)
    const waited = st.viAt[s.id] == null || st.viAt[s.id] > s.start + 0.05;
    st.log.push({ id: s.id, start: s.start, shownAt: Math.round(t * 100) / 100, latency: Math.round(Math.max(0, t - s.start) * 100) / 100, sau_tua: afterSeek || waited, cho_dich: waited });
    if (st.log.length > 5000) st.log.shift();
  }

  // Giữ service worker sống và hàng đợi theo vị trí đang xem; tự chạy lại nếu bị dừng
  setInterval(() => {
    if (!st || !st.active || !st.started || !st.sents.length) return; // còn đang lấy phụ đề: chưa có gì để giữ
    const v = video();
    if (!v || v.paused) return;
    chrome.runtime.sendMessage({ type: 'philo:seek', videoId: st.videoId, position: v.currentTime }).then(maybeRestart).catch(() => {});
    updateChip();
  }, 15000);
  function maybeRestart(r) {
    if (r && r.restart && st?.active && st.started && st.sents.length) {
      chrome.runtime.sendMessage({ type: 'philo:start', videoId: st.videoId, title: st.title, sents: st.sents, position: video()?.currentTime || 0 }).catch(() => {});
    }
  }

  /* ---------- Lồng tiếng (luật K5) ---------- */
  let dub = { on: false, speaking: false, pending: -1, origVolume: null, ducked: false, audio: null, cache: new Map(), voice: null };
  function viVoice() {
    const vs = speechSynthesis.getVoices().filter((v) => (v.lang || '').toLowerCase().startsWith('vi'));
    return vs.find((v) => settings.browserVoice && v.name === settings.browserVoice)
      || vs.find((v) => /natural|online/i.test(v.name)) || vs[0] || null;
  }
  // Edge nạp danh sách giọng chậm: chờ tối đa 2 giây
  function voicesReady() {
    if (speechSynthesis.getVoices().length) return Promise.resolve();
    return new Promise((res) => {
      const done = () => { speechSynthesis.removeEventListener('voiceschanged', done); res(); };
      speechSynthesis.addEventListener('voiceschanged', done);
      setTimeout(done, 2000);
    });
  }
  // Giọng Kyma tốn phí: chỉ dùng khi người dùng chọn rõ trong Cài đặt. "Tự chọn" = giọng miễn phí của trình duyệt.
  function dubKyma() { return settings.dubSource === 'kyma'; }
  function duck() {
    const v = video();
    if (!v || dub.ducked) return;
    dub.origVolume = v.volume;
    v.volume = Math.max(0, Math.min(1, dub.origVolume * (settings.duck ?? 0.15)));
    dub.ducked = true;
  }
  function unduck() {
    const v = video();
    if (dub.ducked && v && dub.origVolume != null) v.volume = dub.origVolume;
    dub.ducked = false;
  }
  async function dubOn() {
    const v = video();
    if (!v || dub.on) return;
    await voicesReady();
    if (dub.on || !settings.dub) return;
    dub.voice = viVoice();
    if (!dub.voice && !dubKyma()) {
      toast('Trình duyệt này chưa có giọng tiếng Việt miễn phí. Mở video bằng Microsoft Edge để lồng tiếng miễn phí, hoặc chọn "Giọng Kyma" trong Cài đặt (tốn khoảng 2–2,5 USD mỗi giờ video).', 12000);
      return; // không hạ tiếng gốc khi không có giọng đọc
    }
    dub.on = true;
    dub.warned = false;
    if (dubKyma()) prefetchTts();
    if (!v.paused) speakCurrent(true);
  }
  function dubOff() {
    dubCancel();
    unduck();
    dub.on = false;
  }
  function dubCancel() {
    dub.pending = -1;
    dub.speaking = false;
    clearTimeout(dub.watchdog);
    dub.token = (dub.token || 0) + 1; // bỏ qua onend/onerror của lượt đọc cũ
    try { speechSynthesis.cancel(); } catch (e) { /* bỏ qua */ }
    if (dub.audio) { dub.audio.pause(); dub.audio = null; }
  }
  function onSentenceChange(i) {
    if (!dub.on || video()?.paused) return;
    if (dub.speaking) { dub.pending = i; return; } // đọc hết câu trước
    speak(i);
  }
  function speakCurrent(force) {
    const v = video();
    if (!st || !v) return;
    const i = C.findAt(st.sents, v.currentTime);
    if (i < 0) return;
    // Chỉ đọc nếu câu chưa trôi qua quá LATE giây (hoặc đang ở giữa câu khi phát tiếp)
    if (force || v.currentTime - st.sents[i].start <= LATE) speak(i);
  }
  const LATE = 3; // đọc trễ tối đa 3 giây so với đầu câu (đọc nhanh hơn để đuổi kịp), quá thì bỏ câu đó
  function afterSpeak(token) {
    if (token != null && token !== dub.token) return; // lượt đọc cũ đã bị hủy
    clearTimeout(dub.watchdog);
    dub.speaking = false;
    const v = video();
    if (!dub.on || !v || v.paused) return;
    const p = dub.pending;
    dub.pending = -1;
    if (p >= 0 && v.currentTime - st.sents[p].start <= LATE) return speak(p);
    // Bỏ các câu đã trôi qua; đọc câu hiện tại nếu còn kịp
    speakCurrent(false);
  }
  function speakBrowser(text, rate, token) {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'vi-VN';
    const voice = dub.voice || viVoice();
    if (voice) u.voice = voice;
    u.rate = Math.min(2, rate);
    u.onstart = duck; // chỉ hạ tiếng gốc khi giọng Việt thật sự bắt đầu đọc
    u.onend = () => afterSpeak(token);
    u.onerror = () => afterSpeak(token);
    // Trình duyệt đôi khi không báo đọc xong (onend) → không đọc câu nào nữa. Hết giờ dự kiến thì tự đi tiếp.
    const est = (text.split(/\s+/).length / (4.2 * u.rate)) * 1000 + 4000;
    dub.watchdog = setTimeout(() => { try { speechSynthesis.cancel(); } catch (e) { /* bỏ qua */ } afterSpeak(token); }, est);
    try { speechSynthesis.cancel(); } catch (e) { /* bỏ hàng chờ cũ của trình duyệt */ }
    speechSynthesis.speak(u);
  }
  async function speak(i) {
    const s = st.sents[i];
    const text = st.vi[s.id];
    const v = video();
    if (!text || !v) return;
    // Thời gian còn lại của câu (đọc nhanh hơn khi bắt đầu trễ)
    const avail = Math.max(0.8, s.end - Math.max(s.start, v.currentTime));
    const rate = C.speechRate(text, avail, v.playbackRate || 1);
    dub.speaking = true;
    const token = dub.token = (dub.token || 0) + 1;
    if (!dubKyma()) return speakBrowser(text, rate, token);
    const url = await ttsFor(s);
    if (token !== dub.token || !dub.on) return;
    if (!url) {
      // Giọng Kyma lỗi: dùng giọng trình duyệt nếu có (Edge), không thì bỏ câu này
      if (viVoice()) return speakBrowser(text, rate, token);
      afterSpeak(token); return;
    }
    const a = new Audio(url);
    a.playbackRate = Math.min(2, rate);
    a.preservesPitch = true;
    dub.audio = a;
    a.onplaying = duck;
    a.onended = () => afterSpeak(token);
    a.onerror = () => afterSpeak(token);
    a.play().catch(() => afterSpeak(token));
  }
  async function ttsFor(s) {
    if (dub.cache.has(s.id)) return dub.cache.get(s.id);
    const text = st.vi[s.id];
    if (!text) return null;
    const p = chrome.runtime.sendMessage({ type: 'philo:tts', text }).then((r) => {
      if (!r?.ok) {
        dub.cache.delete(s.id); // lần sau thử lại
        if (!dub.warned) { dub.warned = true; toast('Philomath: ' + (r?.error || 'không tạo được giọng đọc'), 9000); }
        return null;
      }
      return r.audio;
    }, () => { dub.cache.delete(s.id); return null; });
    dub.cache.set(s.id, p);
    return p;
  }
  function prefetchTts() {
    if (!st || !dub.on || !dubKyma()) return;
    const v = video();
    const i = Math.max(0, C.findAt(st.sents, v?.currentTime || 0));
    if (v?.paused) return;
    for (let k = i; k < Math.min(st.sents.length, i + 2); k++) if (st.vi[st.sents[k].id]) ttsFor(st.sents[k]);
  }

  /* ---------- Chuyển video (YouTube không tải lại trang) ---------- */
  document.addEventListener('yt-navigate-finish', () => {
    if (st && st.videoId !== currentVideoId()) { stop(true); st = null; }
    setTimeout(ensureUI, 800);
  });

  loadSettings();
  loadShortcuts();
  window.addEventListener('focus', loadShortcuts); // người dùng vừa đổi phím ở trang phím tắt
  const iv = setInterval(() => { if (ensureUI()) clearInterval(iv); }, 1000);
})();
