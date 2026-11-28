const C = globalThis.PhiloCore;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let tabId = null;
let state = null; // {kind:'video'|'page'|'listen', ...}
let history = [];  // hỏi đáp của nguồn hiện tại
let lastKey = '';
let userScrollAt = 0;

/* ---------- Tab ---------- */
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('on', p.id === b.dataset.pane));
  $('askbar').hidden = b.dataset.pane !== 'qa';
  if (b.dataset.pane === 'notes') renderNotes();
}));

/* ---------- Lấy trạng thái từ trang đang mở ---------- */
async function refresh() {
  const forced = new URLSearchParams(location.search).get('tab'); // mở side panel như một trang (kiểm thử)
  if (forced) tabId = Number(forced);
  else { const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); tabId = tab?.id ?? null; }
  let st = null;
  if (tabId != null) st = await chrome.tabs.sendMessage(tabId, { type: 'philo:get-state' }).catch(() => null);
  if (!st || (!st.sents?.length && !st.blocks?.length)) {
    const ls = await chrome.runtime.sendMessage({ type: 'philo:listen-state', tabId }).catch(() => null);
    if (ls?.ok && ls.sents?.length) st = { ...ls, kind: 'listen' };
  }
  state = st;
  const key = st ? (st.kind === 'page' ? st.url : st.kind === 'listen' ? 'listen:' + tabId : st.videoId) : '';
  if (key !== lastKey) { lastKey = key; history = []; renderChat(); }
  renderHeader();
  renderLines();
}

function renderHeader() {
  if (!state || (!state.sents?.length && !state.blocks?.length)) { $('title').textContent = ''; $('meta').textContent = ''; return; }
  $('title').textContent = state.title || '';
  if (state.kind === 'page') {
    const n = state.blocks.length, d = Object.keys(state.vi || {}).length;
    $('meta').textContent = `Bài viết · đã dịch ${d}/${n} đoạn`;
  } else {
    const d = Object.keys(state.vi || {}).length, n = state.sents.length;
    const parts = [`${state.kind === 'listen' ? 'Nghe tab' : 'Video'} · đã dịch ${d}/${n} câu`];
    if (state.cost) parts.push(`${state.cost.toFixed(4)} USD`);
    if (state.firstSec) parts.push(`phụ đề đầu sau ${state.firstSec.toFixed(1)} giây`);
    if (state.lag != null) parts.push(`trễ khoảng ${Math.round(state.lag)} giây`);
    $('meta').textContent = parts.join(' · ');
  }
}

function renderLines() {
  const box = $('lineList');
  if (!state || (!state.sents?.length && !state.blocks?.length)) {
    box.innerHTML = '<div class="empty">Mở video YouTube và bấm nút <b>VI</b> trên trình phát, hoặc bấm "Dịch trang này" trên một bài viết.</div>';
    return;
  }
  const items = state.kind === 'page'
    ? state.blocks.map((src, i) => ({ id: i + 1, src, t: null }))
    : state.sents.map((s) => ({ id: s.id, src: s.src, t: s.start }));
  if (box.dataset.key !== lastKey || box.children.length !== items.length) {
    box.dataset.key = lastKey;
    box.innerHTML = items.map((it) => `<div class="line" data-id="${it.id}" data-t="${it.t ?? ''}">
      <span class="t">${it.t != null ? C.fmtTime(it.t) : '¶' + it.id}</span>
      <div><div class="en">${esc(it.src)}</div><div class="vi">${esc(state.vi?.[it.id] || '')}</div></div>
      <button class="save" title="Lưu vào ghi chú">＋</button></div>`).join('');
  } else {
    for (const el of box.children) {
      const vi = state.vi?.[el.dataset.id] || '';
      const v = el.querySelector('.vi');
      if (v.textContent !== vi) v.textContent = vi;
    }
  }
}

$('lineList').addEventListener('click', async (e) => {
  const line = e.target.closest('.line');
  if (!line || !state) return;
  const id = Number(line.dataset.id);
  if (e.target.classList.contains('save')) {
    const src = line.querySelector('.en').textContent, vi = line.querySelector('.vi').textContent;
    await saveNote({ type: 'line', text: vi || src, en: src, time: line.dataset.t ? Number(line.dataset.t) : null });
    e.target.textContent = '✓';
    return;
  }
  if (line.dataset.t !== '' && state.kind === 'video') chrome.tabs.sendMessage(tabId, { type: 'philo:seek-to', time: Number(line.dataset.t) });
  if (state.kind === 'page') chrome.tabs.sendMessage(tabId, { type: 'philo:scroll-to', id });
});
$('lineList').addEventListener('wheel', () => { userScrollAt = Date.now(); });

// Tô câu đang phát
setInterval(async () => {
  if (!state || state.kind !== 'video' || tabId == null) return;
  const r = await chrome.tabs.sendMessage(tabId, { type: 'philo:time' }).catch(() => null);
  if (!r) return;
  const box = $('lineList');
  const cur = box.querySelector('.line.now');
  const s = r.idx >= 0 ? state.sents[r.idx] : null;
  const el = s ? box.querySelector(`.line[data-id="${s.id}"]`) : null;
  if (cur !== el) {
    cur?.classList.remove('now');
    el?.classList.add('now');
    if (el && $('follow').checked && Date.now() - userScrollAt > 4000) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}, 700);

chrome.runtime.onMessage.addListener((msg) => {
  if (!state) return;
  if (msg.type === 'philo:batch' && state.kind === 'video' && msg.videoId === state.videoId) {
    state.vi = state.vi || {};
    for (const it of msg.items) state.vi[it.id] = it.vi;
    if (msg.cost != null) state.cost = msg.cost;
    renderLines(); renderHeader();
  }
  if (msg.type === 'philo:listen-update' && state.kind === 'listen' && msg.tabId === tabId) refresh();
  if (msg.type === 'philo:page-update' && state.kind === 'page') refresh();
});
chrome.tabs.onActivated.addListener(() => setTimeout(refresh, 200));
chrome.tabs.onUpdated.addListener((id, info) => { if (id === tabId && (info.status === 'complete' || info.url)) setTimeout(refresh, 1500); });
setInterval(() => { if (!state || (!state.sents?.length && !state.blocks?.length)) refresh(); }, 3000);

/* ---------- Công cụ ---------- */
$('exportSrt').onclick = async () => {
  // Xuất được cả khi VI đang tắt: lấy bản dịch đã lưu của video; tên file ghi model và giờ xuất để không trùng
  const vid = state?.videoId;
  const r = vid ? await chrome.runtime.sendMessage({ type: 'philo:record', videoId: vid }).catch(() => null) : null;
  const rec = r?.rec || null;
  const src = state?.sents?.length ? state : rec?.sents?.length ? rec : null;
  if (!src) return alert('Video này chưa được dịch. Bấm VI trên video để dịch trước.');
  const vi = { ...(rec?.vi || {}), ...(state?.vi || {}) };
  // Chưa dịch xong: hỏi trước, và ghi rõ "chưa đủ" trong tên file
  const nAll = src.sents.length, nDone = src.sents.filter((x) => vi[x.id]).length;
  if (nDone < nAll && !confirm(`Video mới dịch ${nDone}/${nAll} câu. Xuất phần đã dịch? Câu chưa dịch sẽ chỉ có tiếng Anh.`)) return;
  const srt = C.toSrt(src.sents, vi);
  const name = (src.title || vid || 'video').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').slice(0, 80).trim();
  const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}h${p2(d.getMinutes())}`;
  download(`${name} (Philomath song ngữ${rec?.model ? ', ' + rec.model : ''}${nDone < nAll ? `, chưa đủ ${nDone} trên ${nAll} câu` : ''}, ${stamp}).srt`, srt, 'application/x-subrip');
};
$('exportLog').onclick = () => {
  if (!state?.log?.length) return alert('Chưa có nhật ký. Xem video một lúc rồi xuất.');
  const lat = state.log.filter((x) => !x.sau_tua).map((x) => x.latency);
  const over = lat.filter((x) => x > 0.5).length;
  const summary = { videoId: state.videoId, title: state.title, firstSec: state.firstSec, cau_da_hien: state.log.length,
    cau_khong_sau_tua: lat.length, tre_qua_0_5s: over, tre_lon_nhat: Math.max(0, ...lat), xuat_luc: new Date().toISOString() };
  download(`philomath-do-tre-${state.videoId}.json`, JSON.stringify({ summary, log: state.log }, null, 1), 'application/json');
};
$('redo').onclick = async () => {
  if (!state || state.kind !== 'video') return;
  if (!confirm('Xóa bản dịch đã lưu của video này và dịch lại từ đầu (tốn phí lại)?')) return;
  await chrome.runtime.sendMessage({ type: 'philo:retranslate', videoId: state.videoId });
  state.vi = {}; renderLines(); // bỏ ngay bản dịch cũ trên khung học, để xuất phụ đề lúc này không trộn bản cũ
  await chrome.tabs.sendMessage(tabId, { type: 'philo:restart' }).catch(() => {});
  setTimeout(refresh, 1500);
};

/* ---------- Hỏi đáp ---------- */
function renderChat() {
  const box = $('chat');
  if (!history.length) { box.innerHTML = '<div class="empty">Hỏi bằng tiếng Việt về nội dung video hoặc bài viết đang mở. Ví dụ: "Ý chính của phần nói về pricing là gì?"</div>'; return; }
  box.innerHTML = history.map((h, i) => h.role === 'user'
    ? `<div class="q">${esc(h.content)}</div>`
    : `<div class="a">${linkify(h.content)}<div class="acts"><button data-save="${i}">＋ Lưu vào ghi chú</button></div></div>`).join('');
  box.scrollIntoView({ block: 'end' });
  $('qa').scrollTop = $('qa').scrollHeight;
}
function mdLite(text) {
  return esc(String(text).replace(/^\s*[*-]\s+/gm, '• ')).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
}
function linkify(text) {
  // Markdown đơn giản: gạch đầu dòng, chữ đậm
  text = String(text).replace(/^\s*[*-]\s+/gm, '• ');
  // Mốc giờ bấm được, kể cả nhiều mốc trong một ngoặc: [11:14, 14:38]
  const T = '\\d{1,2}:\\d{2}(?::\\d{2})?';
  return esc(text).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(new RegExp(`\\[(${T}(?:\\s*[,;]\\s*${T})*)\\]`, 'g'), (m, list) =>
    '[' + list.replace(new RegExp(T, 'g'), (t) => `<span class="ts" data-t="${C.parseTime(t)}">${t}</span>`) + ']');
}
$('chat').addEventListener('click', async (e) => {
  const ts = e.target.closest('.ts');
  if (ts && state?.kind === 'video') chrome.tabs.sendMessage(tabId, { type: 'philo:seek-to', time: Number(ts.dataset.t) });
  const sv = e.target.dataset.save;
  if (sv != null) {
    const a = history[Number(sv)], q = history[Number(sv) - 1];
    await saveNote({ type: 'answer', text: a.content, question: q?.content });
    e.target.textContent = '✓ Đã lưu';
  }
});
async function ask() {
  const q = $('question').value.trim();
  if (!q) return;
  if (!state || (!state.sents?.length && !state.blocks?.length)) { alert('Chưa có nội dung. Bấm VI trên video hoặc "Dịch trang này" trước.'); return; }
  $('question').value = '';
  history.push({ role: 'user', content: q });
  history.push({ role: 'assistant', content: '…đang trả lời' });
  renderChat();
  $('ask').disabled = true;
  const r = await chrome.runtime.sendMessage({ type: 'philo:ask', kind: state.kind === 'page' ? 'page' : 'video', videoId: state.videoId, url: state.url,
    listenTabId: state.kind === 'listen' ? tabId : null, question: q, history: history.slice(0, -2).slice(-6) });
  $('ask').disabled = false;
  history[history.length - 1] = { role: 'assistant', content: r?.ok ? r.answer : 'Lỗi: ' + (r?.error || 'không trả lời được') };
  renderChat();
}
$('ask').onclick = ask;
$('question').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } });

/* ---------- Ghi chú ---------- */
async function saveNote(n) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const note = { id, createdAt: Date.now(), kind: state?.kind, title: state?.title || '', videoId: state?.videoId || null, url: state?.url || null, ...n };
  await chrome.storage.local.set({ ['note:' + id]: note });
}
async function allNotes() {
  const all = await chrome.storage.local.get(null);
  return Object.entries(all).filter(([k]) => k.startsWith('note:')).map(([, v]) => v).sort((a, b) => b.createdAt - a.createdAt);
}
function srcLink(n) {
  if (n.videoId) return `https://www.youtube.com/watch?v=${n.videoId}${n.time != null ? `&t=${Math.floor(n.time)}s` : ''}`;
  return n.url || '';
}
async function renderNotes() {
  const notes = await allNotes();
  $('noteList').innerHTML = notes.length ? notes.map((n) => `<div class="note"><button class="del" data-del="${n.id}">Xóa</button>
    <div class="src">${esc(n.title)}${n.time != null ? ` · <a data-open="${esc(srcLink(n))}">${C.fmtTime(n.time)}</a>` : ''} · ${new Date(n.createdAt).toLocaleString('vi-VN')}</div>
    ${n.question ? `<div class="muted">Hỏi: ${esc(n.question)}</div>` : ''}
    <div class="txt">${mdLite(n.text)}</div>${n.en ? `<div class="muted">${esc(n.en)}</div>` : ''}</div>`).join('')
    : '<div class="empty">Chưa có ghi chú. Bấm ＋ cạnh một câu thoại hoặc một câu trả lời để lưu.</div>';
}
$('noteList').addEventListener('click', async (e) => {
  if (e.target.dataset.del) { await chrome.storage.local.remove('note:' + e.target.dataset.del); renderNotes(); }
  if (e.target.dataset.open) chrome.tabs.create({ url: e.target.dataset.open });
});
$('addNote').onclick = async () => {
  const t = $('ownNote').value.trim();
  if (!t) return;
  await saveNote({ type: 'own', text: t, time: null });
  $('ownNote').value = '';
  renderNotes();
};
$('exportMd').onclick = async () => {
  const notes = await allNotes();
  if (!notes.length) return alert('Chưa có ghi chú.');
  const groups = new Map();
  for (const n of notes.slice().reverse()) {
    const k = n.title || 'Không rõ nguồn';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(n);
  }
  let md = `# Ghi chú Philomath\n\nXuất lúc ${new Date().toLocaleString('vi-VN')}\n`;
  for (const [title, ns] of groups) {
    md += `\n## ${title}\n\n`;
    const first = ns.find((n) => n.videoId || n.url);
    if (first) md += `Nguồn: ${first.videoId ? `https://www.youtube.com/watch?v=${first.videoId}` : first.url}\n\n`;
    for (const n of ns) {
      const t = n.time != null ? `[${C.fmtTime(n.time)}](${srcLink(n)}) ` : '';
      if (n.type === 'answer') md += `- **Hỏi:** ${n.question || ''}\n  **Đáp:** ${n.text.replace(/\n/g, '\n  ')}\n`;
      else md += `- ${t}${n.text}${n.en ? `  \n  _${n.en}_` : ''}\n`;
    }
  }
  download(`philomath-ghi-chu-${new Date().toISOString().slice(0, 10)}.md`, md, 'text/markdown');
};

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

refresh();

// Nhắc phím tắt ngay trong khung học
chrome.commands?.getAll?.().then((cmds) => {
  const k = Object.fromEntries(cmds.filter((c) => c.shortcut).map((c) => [c.name, c.shortcut]));
  const el = document.getElementById('keyhint');
  if (!el) return;
  el.replaceChildren();
  const add = (key, what) => { const b = document.createElement('kbd'); b.textContent = key; el.append(b, ' ' + what + '   '); };
  if (k.panel) add(k.panel, 'mở khung này');
  add('G', 'lưu câu đang nói');
  add('H', 'xem phím (trên YouTube khi bật VI)');
}).catch(() => {});
