const C = globalThis.PhiloCore;
const $ = (id) => document.getElementById(id);
const say = (t, cls = '') => { $('msg').textContent = t; $('msg').className = 'status ' + cls; };

(async () => {
  const forced = new URLSearchParams(location.search).get('tab'); // mở popup như một trang (kiểm thử, chụp ảnh hướng dẫn)
  const [tab] = forced ? [await chrome.tabs.get(Number(forced))] : await chrome.tabs.query({ active: true, currentWindow: true });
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
    if (st?.active) $('video').querySelector('.l').textContent = '■ Tắt dịch video này';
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
  if (ls?.active) $('listen').querySelector('.l').textContent = '■ Dừng nghe tab này';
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
  const sc = Object.fromEntries(cmds.filter((c) => c.shortcut).map((c) => [c.name, c.shortcut]));
  // Ghi phím ngay trên từng nút (nút chưa có phím thì không ghi)
  document.querySelectorAll('kbd[data-cmd]').forEach((k) => { k.textContent = sc[k.dataset.cmd] || ''; });
  // 4 phím chính luôn hiện (chưa có phím thì ghi "chưa đặt"); lệnh phụ chỉ hiện khi người dùng đã tự đặt
  const rows = [['translate', 'dịch video / dịch trang, bấm lại để tắt'], ['mode', 'song ngữ / chỉ tiếng Việt'], ['panel', 'mở khung học'], ['selection', 'dịch đoạn chữ đang bôi đen'],
    ['repeat', 'nghe lại câu (YouTube)', 1], ['listen', 'nghe và dịch tab', 1], ['options', 'mở Cài đặt', 1]];
  const openTab = (url) => (e) => { e.preventDefault(); chrome.tabs.create({ url }); window.close(); };
  const openKeys = openTab(/Edg\//.test(navigator.userAgent) ? 'edge://extensions/shortcuts' : 'chrome://extensions/shortcuts');
  for (const [name, what, opt] of rows) {
    if (opt && !sc[name]) continue;
    // Phím chưa đặt (trình duyệt không tự gán phím mới khi nâng cấp tiện ích): bấm để tự gán
    let k;
    if (sc[name]) { k = document.createElement('kbd'); k.textContent = sc[name]; }
    else { k = document.createElement('a'); k.href = '#'; k.className = 'set'; k.textContent = 'chưa đặt · bấm để gán'; k.onclick = openKeys; }
    const d = document.createElement('span'); d.textContent = what;
    $('keyrows').append(k, d);
  }
  $('chkeys').onclick = openKeys;
  $('guide').onclick = openTab(chrome.runtime.getURL('src/guide.html'));
  $('opts').onclick = (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); };
})();
