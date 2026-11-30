/* Philomath — dịch trang bài viết, chèn qua activeTab khi người dùng bấm "Dịch trang này".
   Tách đoạn theo chữ thật trên trang (cả trang dùng <br><br> thay cho <p>), dịch phần đang nhìn trước,
   chèn bản Việt ngay sau đúng đoạn đó, không sửa nội dung gốc. */
(() => {
  if (window.__philoPage) { window.__philoPage.toggle(); return; }
  // Thanh / bản dịch của bản tiện ích cũ còn sót trên trang (vừa cập nhật tiện ích, chưa F5): dọn đi, không để thanh cũ đứng yên (QA 30/11)
  document.querySelectorAll('.philo-bar, .philo-vi-block').forEach((el) => el.remove());
  const SKIP = 'nav, footer, aside, code, pre, script, style, noscript, button, select, textarea, form, svg, [aria-hidden="true"], [contenteditable="true"], .philo-vi-block, .philo-bar';
  const BLOCK_DISPLAY = /^(block|list-item|table-cell|table-caption|flex|grid|flow-root)$/;
  const dispCache = new WeakMap();
  const isBlockEl = (el) => {
    if (dispCache.has(el)) return dispCache.get(el);
    const v = BLOCK_DISPLAY.test(getComputedStyle(el).display);
    dispCache.set(el, v);
    return v;
  };

  /* ---------- Tách đoạn ---------- */
  const segs = [];
  let cur = null;
  let brRun = 0;
  const endSeg = () => { if (cur && cur.nodes.length) segs.push(cur); cur = null; brRun = 0; };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (n.nodeType === 1) {
        if (n.matches(SKIP) || (n.offsetParent === null && getComputedStyle(n).position !== 'fixed' && n.tagName !== 'BR')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let lastBlock = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === 1) {
      if (n.tagName === 'BR') { brRun++; if (brRun >= 2) endSeg(); continue; }
      if (/^H[1-6]$/.test(n.tagName) || isBlockEl(n)) { endSeg(); lastBlock = n; }
      continue;
    }
    const t = n.nodeValue;
    if (!t.trim()) continue;
    brRun = 0;
    // Khối gần nhất chứa nút chữ này
    let blk = n.parentElement;
    while (blk && blk !== document.body && !isBlockEl(blk)) blk = blk.parentElement;
    if (cur && cur.block !== blk) endSeg();
    if (!cur) cur = { block: blk, nodes: [], heading: !!(blk && /^H[1-6]$/.test(blk.tagName)) };
    cur.nodes.push(n);
  }
  endSeg();

  const blocks = [];
  for (const sg of segs) {
    const src = sg.nodes.map((x) => x.nodeValue).join(' ').replace(/\s+/g, ' ').trim();
    if (src.split(' ').length < 3 || !/[a-zA-Z]{2,}/.test(src)) continue;
    blocks.push({ id: blocks.length + 1, nodes: sg.nodes, heading: sg.heading, src: src.slice(0, 4000) });
  }

  const vi = {};
  const sent = new Set();
  let visible = true;

  /* ---------- Thanh điều khiển ---------- */
  const bar = document.createElement('div');
  bar.className = 'philo-bar';
  bar.innerHTML = '<b>Philomath</b> <span class="philo-bar-st">đang dịch…</span> <button data-a="mode"><span class="l">Chỉ tiếng Việt</span><kbd data-cmd="mode"></kbd></button> <button data-a="hide"><span class="l">Ẩn bản dịch</span><kbd data-cmd="translate"></kbd></button> <button data-a="retryall" hidden>Thử lại đoạn lỗi</button> <button data-a="redo" title="Xóa bản dịch đã lưu của trang này và dịch lại từ đầu">Dịch lại</button> <button data-a="close">×</button>';
  document.body.appendChild(bar);
  const stEl = bar.querySelector('.philo-bar-st');
  const modeBtn = bar.querySelector('[data-a="mode"]');
  const hideBtn = bar.querySelector('[data-a="hide"]');
  const retryAllBtn = bar.querySelector('[data-a="retryall"]');
  // Ghi phím tắt đang đặt ngay trên nút (Alt+M đổi chế độ, Alt+V ẩn/hiện bản dịch)
  chrome.runtime.sendMessage({ type: 'philo:shortcuts' }).then((r) => {
    bar.querySelectorAll('kbd[data-cmd]').forEach((k) => { k.textContent = r?.keys?.[k.dataset.cmd] || ''; });
  }).catch(() => {});
  const failed = new Set(); // id đoạn đang hiện nút "Thử lại"
  function setViOnly(on) {
    document.documentElement.classList.toggle('philo-vi-only', on);
    modeBtn.querySelector('.l').textContent = on ? 'Song ngữ' : 'Chỉ tiếng Việt';
  }
  bar.addEventListener('click', (e) => {
    const a = e.target.closest?.('[data-a]')?.dataset.a;
    if (a === 'mode') { if (!visible) toggle(true); setViOnly(!document.documentElement.classList.contains('philo-vi-only')); }
    if (a === 'hide') toggle();
    if (a === 'redo') redo();
    if (a === 'retryall') retry([...failed]);
    if (a === 'close') { toggle(false); bar.remove(); }
  });
  async function redo() {
    if (!confirm('Xóa bản dịch đã lưu của trang này và dịch lại từ đầu? (tốn thêm một ít phí AI nếu dùng Kyma)')) return;
    await chrome.runtime.sendMessage({ type: 'philo:page-reset', url: location.href }).catch(() => {});
    for (const k of Object.keys(vi)) delete vi[k];
    for (const b of blocks) if (b.viEl) clearFailed(b, '');
    failed.clear();
    sent.clear(); queue = [];
    toggle(true);
    status();
    enqueue(blocks.map((b) => b.id));
  }
  function toggle(force) {
    visible = force ?? !visible;
    if (!visible) setViOnly(false); // ẩn bản dịch thì luôn trả về bản gốc tiếng Anh
    document.documentElement.classList.toggle('philo-hide', !visible);
    if (!document.body.contains(bar)) document.body.appendChild(bar);
    hideBtn.querySelector('.l').textContent = visible ? 'Ẩn bản dịch' : 'Hiện bản dịch';
  }
  let fbNote = ''; // model đang chọn hết lượt / lỗi: ghi đang dịch bằng model dự phòng nào
  let slowNote = ''; // hơn 20 giây không có đoạn dịch mới mà lượt dịch vẫn chạy: AI đang trả lời chậm
  function status() {
    const d = Object.keys(vi).length;
    const f = failed.size;
    retryAllBtn.hidden = !f;
    stEl.textContent = (fbNote && blocks.length ? fbNote + ' · ' : '') + (!blocks.length ? 'không tìm thấy đoạn văn tiếng Anh nào'
      : d >= blocks.length ? `đã dịch ${d} đoạn`
      : d + f >= blocks.length ? `đã dịch ${d}/${blocks.length} đoạn · ${f} đoạn chưa dịch được`
      : `đang dịch ${d}/${blocks.length} đoạn…${f ? ` · ${f} đoạn lỗi` : ''}${slowNote ? ' · ' + slowNote : ''}`);
  }

  /* ---------- Chèn bản dịch ---------- */
  function render(id, text) {
    const b = blocks[id - 1];
    if (!b) return;
    if (text) vi[id] = text;
    if (!b.viEl) {
      const last = b.nodes[b.nodes.length - 1];
      // Chèn sau nút cuối của đoạn; ra khỏi thẻ liên kết để bản dịch không thành link
      let anchor = last;
      while (anchor.parentElement && anchor.parentElement.closest('a') && anchor.parentElement !== document.body) anchor = anchor.parentElement;
      // Ra khỏi thẻ định dạng chỉ bọc phần cuối đoạn (vd. chú thích [1] chữ xám <font color>), để bản Việt không bị xám
      while (anchor.parentElement && anchor.parentElement !== document.body && !anchor.parentElement.contains(b.nodes[0])
        && !isBlockEl(anchor.parentElement)) anchor = anchor.parentElement;
      const v = document.createElement('span');
      v.className = 'philo-vi-block' + (b.heading ? ' philo-vi-heading' : '');
      v.dataset.id = String(id);
      anchor.parentNode.insertBefore(v, anchor.nextSibling);
      b.viEl = v;
      // Đánh dấu chữ gốc đã có bản dịch (chế độ "Chỉ tiếng Việt" chỉ ẩn phần này)
      b.srcEls = [];
      for (const tn of b.nodes) {
        if (!tn.parentNode || tn.parentNode.classList?.contains('philo-src')) continue;
        const w = document.createElement('span');
        w.className = 'philo-src';
        tn.parentNode.insertBefore(w, tn);
        w.appendChild(tn);
        b.srcEls.push(w);
      }
    }
    if (text) { failed.delete(id); clearFailed(b, text); } else b.viEl.textContent = text;
  }
  function clearFailed(b, text) {
    b.viEl.classList.remove('philo-vi-fail');
    (b.srcEls || []).forEach((w) => w.classList.remove('philo-keep'));
    b.viEl.textContent = text;
  }
  // Gửi dịch lại các đoạn lỗi (một đoạn từ nút dưới đoạn, hoặc tất cả từ thanh điều khiển)
  function retry(ids) {
    for (const id of ids) {
      const b = blocks[id - 1];
      if (!b || vi[id]) continue;
      failed.delete(id);
      if (b.viEl) { b.viEl.classList.remove('philo-vi-fail'); b.viEl.textContent = 'đang dịch lại…'; }
      sent.delete(id);
    }
    status();
    enqueue(ids);
  }

  // Đoạn model không dịch được: hiện dòng báo ngay dưới đoạn, bấm thì chỉ dịch lại đoạn đó
  function markFailed(id) {
    const b = blocks[id - 1];
    if (!b || vi[id]) return;
    render(id, '');
    b.viEl.classList.add('philo-vi-fail');
    (b.srcEls || []).forEach((w) => w.classList.add('philo-keep')); // "Chỉ tiếng Việt" vẫn hiện chữ gốc của đoạn chưa dịch
    b.viEl.innerHTML = '';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'philo-retry';
    btn.textContent = 'Chưa dịch được đoạn này · Thử lại';
    btn.addEventListener('click', (e) => {
      // Nút nằm trong trang của người khác: không để trang bắt cú bấm (thẻ link, thẻ mở/đóng…)
      e.preventDefault(); e.stopPropagation();
      retry([id]);
    });
    b.viEl.appendChild(btn);
    delete vi[id];
    failed.add(id);
    status();
  }

  /* ---------- Gửi dịch: phần đang nhìn trước ---------- */
  let queue = [];
  let timer = null;
  function enqueue(ids) {
    for (const id of ids) if (!sent.has(id)) { sent.add(id); queue.push(id); }
    clearTimeout(timer);
    timer = setTimeout(flush, 150);
  }
  function flush() {
    if (!queue.length) return;
    const ids = queue.splice(0, queue.length);
    chrome.runtime.sendMessage({ type: 'philo:page', url: location.href, title: document.title, blocks: ids.map((id) => ({ id, src: blocks[id - 1].src })) });
  }
  const io = new IntersectionObserver((entries) => {
    const ids = entries.filter((e) => e.isIntersecting).map((e) => Number(e.target.dataset.philoMark));
    if (ids.length) enqueue(ids);
  }, { rootMargin: '600px 0px' });
  for (const b of blocks) {
    const mark = document.createElement('span');
    mark.className = 'philo-mark';
    mark.dataset.philoMark = String(b.id);
    b.nodes[0].parentNode.insertBefore(mark, b.nodes[0]);
    io.observe(mark);
  }
  // Sau phần đang nhìn, dịch nốt cả bài ở nền (để hỏi đáp có đủ nội dung)
  setTimeout(() => enqueue(blocks.map((b) => b.id)), 2500);

  // Canh chừng: hơn 20 giây không nghe gì mà lượt dịch vẫn chạy thì báo AI chậm (giữ dòng model dự phòng, QA 30/11).
  // Chrome có thể tắt service worker giữa chừng (lượt dịch mất, không ai báo): hơn 60 giây không nghe gì mà
  // không còn lượt nào chạy thì gửi lại phần còn thiếu (dịch tiếp từ bản đã lưu).
  let lastMsgAt = Date.now(), resumes = 0, lastDone = 0;
  const slowAfter = window.__philoSlowMs || 20000; // bản kiểm đặt ngắn hơn
  setInterval(async () => {
    if (!document.body.contains(bar)) return;
    const pending = [...sent].filter((id) => !vi[id] && !failed.has(id));
    const quiet = Date.now() - lastMsgAt;
    if (!pending.length || queue.length || quiet < slowAfter) return;
    const r = await chrome.runtime.sendMessage({ type: 'philo:page-running', url: location.href }).catch(() => null);
    if (r?.running) { if (!slowNote) { slowNote = 'AI trả lời chậm, Philomath vẫn đang chờ'; status(); } return; }
    if (quiet < 60000) return;
    lastMsgAt = Date.now();
    const d = Object.keys(vi).length;
    if (d > lastDone) { resumes = 0; lastDone = d; }
    if (++resumes > 3) { pending.forEach(markFailed); return; } // gửi lại 3 lần không tiến: để người dùng bấm "Thử lại"
    pending.forEach((id) => sent.delete(id));
    stEl.textContent = 'Lượt dịch bị Chrome ngắt giữa chừng, Philomath đang dịch tiếp phần còn lại…';
    enqueue(pending);
  }, 4000);

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (/^philo:page-(batch|error|wait|failed|note)$/.test(msg.type)) { lastMsgAt = Date.now(); slowNote = ''; }
    if (msg.type === 'philo:page-mode') { if (!visible) toggle(true); setViOnly(!document.documentElement.classList.contains('philo-vi-only')); } // phím tắt Alt+S
    // Chốt câu lý do đầu tiên cho cả lượt dịch và các lần 'Thử lại' (QA 30/11: một lượt bài dài đổi câu 3 lần)
    if (msg.type === 'philo:page-note') { fbNote = fbNote || msg.note || ''; status(); }
    if (msg.type === 'philo:page-batch') { msg.items.forEach((it) => render(it.id, it.vi)); status(); chrome.runtime.sendMessage({ type: 'philo:page-update' }).catch(() => {}); }
    // Chỉ là báo đoạn hỏng của lượt vừa chạy: đếm theo mọi đoạn đang lỗi trên trang để thanh nổi khớp với trang
    if (msg.type === 'philo:page-error') { if (msg.failedOnly) status(); else stEl.textContent = 'lỗi: ' + msg.error; }
    if (msg.type === 'philo:page-wait') stEl.textContent = `${msg.name || 'Nhà cung cấp AI'} đang giới hạn số lần gọi, Philomath chờ khoảng ${msg.sec} giây rồi dịch tiếp…`;
    if (msg.type === 'philo:page-failed') (msg.ids || []).forEach(markFailed);
    if (msg.type === 'philo:get-state') { reply({ ok: true, kind: 'page', url: location.href, title: document.title, blocks: blocks.map((b) => b.src), vi }); return; }
    if (msg.type === 'philo:scroll-to') { (blocks[msg.id - 1]?.viEl || blocks[msg.id - 1]?.nodes[0]?.parentElement)?.scrollIntoView({ block: 'center', behavior: 'smooth' }); reply({ ok: true }); }
  });

  window.__philoPage = { toggle: () => toggle() };
  status();
})();
