/* Philomath — lớp phụ đề nổi cho chế độ "Nghe và dịch tab này" (video không có phụ đề, trang bất kỳ). */
(() => {
  if (window.__philoListen) { window.__philoListen.show(); return; }
  const box = document.createElement('div');
  box.className = 'philo-listen';
  box.innerHTML = '<div class="philo-listen-head"><b>Philomath</b> <span class="philo-listen-lag">đang nghe…</span> <button title="Ẩn">×</button></div><div class="philo-listen-en"></div><div class="philo-listen-vi">Đang nghe âm thanh của tab. Phụ đề tiếng Việt sẽ hiện sau vài giây.</div>';
  const css = document.createElement('style');
  css.textContent = `.philo-listen{position:fixed;left:50%;bottom:6%;transform:translateX(-50%);z-index:2147483646;max-width:min(860px,90vw);
    background:rgba(10,10,10,.84);color:#fff;border-radius:12px;padding:8px 16px 12px;font:16px/1.4 "Segoe UI",Roboto,Arial,sans-serif;text-align:center;box-shadow:0 8px 28px rgba(0,0,0,.35)}
    .philo-listen-head{font-size:12px;color:#f0a35e;display:flex;gap:8px;justify-content:center;align-items:center;margin-bottom:4px}
    .philo-listen-head button{background:none;border:none;color:#bbb;cursor:pointer;font-size:16px;line-height:1}
    .philo-listen-en{font-size:13px;color:#cfcfcf;margin-bottom:2px}.philo-listen-vi{font-size:22px;font-weight:500}`;
  document.documentElement.appendChild(css);
  document.body.appendChild(box);
  box.querySelector('button').onclick = () => { box.style.display = 'none'; };
  const en = box.querySelector('.philo-listen-en'), vi = box.querySelector('.philo-listen-vi'), lag = box.querySelector('.philo-listen-lag');
  let stopped = false;
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'philo:listen-line' && !stopped) {
      box.style.display = 'block';
      en.textContent = msg.src;
      vi.textContent = msg.vi || '…';
      if (msg.lag != null) lag.textContent = `trễ khoảng ${Math.round(msg.lag)} giây`;
    }
    if (msg.type === 'philo:listen-stopped') { stopped = true; lag.textContent = 'đã dừng nghe'; setTimeout(() => box.remove(), 2500); window.__philoListen = null; }
  });
  window.__philoListen = { show: () => { box.style.display = 'block'; } };
})();
