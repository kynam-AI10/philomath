const C = globalThis.PhiloCore;
const $ = (id) => document.getElementById(id);
const say = (t, cls = '') => { $('msg').textContent = t; $('msg').className = 'status ' + cls; };

(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab?.url || '';
  const isWatch = /^https:\/\/www\.youtube\.com\/watch/.test(url);
  const isWeb = /^https?:\/\//.test(url) && !/^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/.test(url);
  const { settings } = await chrome.storage.local.get('settings');
  const k = 'usage:' + new Date().toISOString().slice(0, 7);
  const u = (await chrome.storage.local.get(k))[k];
  $('usage').textContent = `Tháng này: ${(u?.usd || 0).toFixed(3)} USD`;
  if (!C.hasChatKey(settings)) say(`Chưa có key ${C.chatProviderName(settings)}. Bấm Cài đặt để dán key.`, 'err');
  else if (settings.provider === 'gemini') $('usage').textContent = 'Đang dùng Google Gemini (gói miễn phí, không tính phí ở đây).';

  $('where').textContent = isWatch ? 'Đang mở video YouTube.' : isWeb ? 'Đang mở một trang web.' : 'Mở một video YouTube hoặc một bài viết để dùng Philomath.';
  $('video').hidden = !isWatch;
  $('panel').hidden = !isWeb;
  $('page').hidden = !isWeb || isWatch;
  $('listen').hidden = !isWeb;

  if (isWatch) {
    const st = await chrome.tabs.sendMessage(tab.id, { type: 'philo:get-state' }).catch(() => null);
    if (st?.active) $('video').textContent = '■ Tắt dịch video này';
    if (!st) say('Tải lại trang YouTube (F5) để Philomath chạy trên trang này.', 'err');
  }

  $('video').onclick = async () => {
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'philo:toggle' }).catch(() => null);
    if (!r) return say('Tải lại trang YouTube (F5) rồi thử lại.', 'err');
    window.close();
  };
  $('panel').onclick = async () => {
    await chrome.sidePanel.open({ tabId: tab.id });
    window.close();
  };
  $('page').onclick = async () => {
    try {
      await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ['src/page.css'] });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/lib/core.js', 'src/page.js'] });
      window.close();
    } catch (e) { say('Không chạy được trên trang này: ' + e.message, 'err'); }
  };
  const ls = isWeb ? await chrome.runtime.sendMessage({ type: 'philo:listen-state', tabId: tab.id }).catch(() => null) : null;
  if (ls?.active) $('listen').textContent = '■ Dừng nghe tab này';
  $('listen').onclick = async () => {
    if (ls?.active) { await chrome.runtime.sendMessage({ type: 'philo:listen-stop', tabId: tab.id }); return window.close(); }
    try {
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
      const r = await chrome.runtime.sendMessage({ type: 'philo:listen-start', tabId: tab.id, streamId, title: tab.title, url });
      if (!r?.ok) return say(r?.error || 'Không bắt đầu được.', 'err');
      await chrome.sidePanel.open({ tabId: tab.id });
      window.close();
    } catch (e) { say('Không thu được âm thanh tab: ' + e.message, 'err'); }
  };
  // Phím tắt đang đặt (người dùng có thể đã đổi): hiện để nhớ, bấm "đổi phím" mở trang phím tắt của trình duyệt
  const cmds = await chrome.commands?.getAll?.().catch(() => []) || [];
  const label = { translate: 'dịch', mode: 'song ngữ / chỉ Việt', panel: 'khung học', repeat: 'nghe lại câu' };
  const keys = cmds.filter((c) => label[c.name] && c.shortcut).map((c) => `${c.shortcut} ${label[c.name]}`);
  $('keys').innerHTML = '';
  $('keys').append('Phím tắt: ' + (keys.length ? keys.join(' · ') : 'chưa đặt') + ' · ');
  const ch = Object.assign(document.createElement('a'), { href: '#', textContent: 'đổi phím' });
  ch.onclick = (e) => { e.preventDefault(); chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }); window.close(); };
  $('keys').append(ch, ' · Trên YouTube khi bật VI: bấm H xem thêm phím (A/S/D câu trước, nghe lại, câu sau; Q tự dừng; R lặp câu…)');
  $('opts').onclick = (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); };
})();
