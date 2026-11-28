// Trang Hướng dẫn: ghi đúng phím đang đặt (người dùng có thể đã đổi hoặc để trống)
const LABEL = {
  translate: 'YouTube: bật/tắt phụ đề Việt. Bài viết: dịch trang, bấm lại để ẩn/hiện bản dịch',
  mode: 'Song ngữ / chỉ tiếng Việt',
  panel: 'Mở khung học (lời thoại, hỏi đáp, ghi chú)',
  selection: 'Dịch đoạn chữ đang bôi đen',
  repeat: 'YouTube: nghe lại câu đang nói',
  options: 'Mở Cài đặt',
  listen: 'Nghe và dịch tab này (cần key Kyma, tốn phí)',
};
async function fill() {
  const cmds = (await chrome.commands?.getAll?.().catch(() => [])) || [];
  const sc = Object.fromEntries(cmds.map((c) => [c.name, c.shortcut || '']));
  document.querySelectorAll('kbd[data-cmd]').forEach((k) => {
    const v = sc[k.dataset.cmd];
    if (v === undefined) return;
    k.textContent = v || 'chưa đặt';
    k.classList.toggle('none', !v);
  });
  const tb = document.getElementById('keytable');
  tb.querySelectorAll('tr:not(:first-child)').forEach((r) => r.remove());
  for (const name of Object.keys(LABEL)) {
    if (!(name in sc)) continue;
    const tr = document.createElement('tr');
    const k = document.createElement('td');
    if (sc[name]) { const kb = document.createElement('kbd'); kb.textContent = sc[name]; k.append(kb); } else { k.textContent = 'chưa đặt'; k.className = 'none'; }
    const d = document.createElement('td'); d.textContent = LABEL[name];
    tr.append(k, d); tb.append(tr);
  }
}
fill();
window.addEventListener('focus', fill);
document.getElementById('chkeys').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: /Edg\//.test(navigator.userAgent) ? 'edge://extensions/shortcuts' : 'chrome://extensions/shortcuts' });
});
