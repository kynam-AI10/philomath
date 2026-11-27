/* Philomath — chạy trong trang YouTube (world MAIN, document_start).
   Việc: bắt gói phụ đề (/api/timedtext) mà trình phát tự tải, và nhờ trình phát tải phụ đề tiếng Anh.
   Không gọi YouTube từ bên ngoài; chỉ đọc thứ trình phát đã tải cho người đang xem. */
(() => {
  if (window.__philoMain) return;
  window.__philoMain = true;
  const TAG = 'philomath';
  const post = (msg) => window.postMessage({ source: TAG + '-main', ...msg }, '*');

  const isTT = (u) => typeof u === 'string' && u.includes('/api/timedtext');

  // Hook XMLHttpRequest
  const oOpen = XMLHttpRequest.prototype.open;
  const oSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) {
    try { this.__philoUrl = String(u); } catch (e) { /* bỏ qua */ }
    return oOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    if (isTT(this.__philoUrl)) {
      this.addEventListener('load', () => {
        let text = '';
        try {
          const rt = this.responseType;
          if (rt === '' || rt === 'text') text = this.responseText;
          else if (rt === 'arraybuffer') text = new TextDecoder().decode(this.response);
          else if (rt === 'json') text = JSON.stringify(this.response);
          else if (rt === 'blob') { this.response.text().then((t) => post({ type: 'timedtext', url: this.__philoUrl, text: t })); return; }
        } catch (e) { text = ''; }
        post({ type: 'timedtext', url: this.__philoUrl, text });
      });
    }
    return oSend.apply(this, arguments);
  };

  // Hook fetch
  const oFetch = window.fetch;
  window.fetch = async function (input, init) {
    const res = await oFetch.apply(this, arguments);
    try {
      const u = typeof input === 'string' ? input : input && input.url;
      if (isTT(u)) res.clone().text().then((text) => post({ type: 'timedtext', url: u, text })).catch(() => {});
    } catch (e) { /* bỏ qua */ }
    return res;
  };

  const player = () => document.getElementById('movie_player');

  function tracks() {
    try {
      const pr = player()?.getPlayerResponse?.() || window.ytInitialPlayerResponse;
      const list = pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      return {
        videoId: pr?.videoDetails?.videoId || null,
        title: pr?.videoDetails?.title || document.title,
        lengthSeconds: Number(pr?.videoDetails?.lengthSeconds || 0),
        tracks: list.map((t) => ({ lang: t.languageCode, kind: t.kind || 'manual', name: t.name?.simpleText || '', baseUrl: t.baseUrl })),
      };
    } catch (e) {
      return { videoId: null, title: document.title, tracks: [], error: String(e) };
    }
  }

  window.addEventListener('message', async (ev) => {
    const d = ev.data;
    if (ev.source !== window || !d || d.source !== TAG + '-iso') return;
    if (d.type === 'get-tracks') post({ type: 'tracks', reqId: d.reqId, ...tracks() });
    if (d.type === 'load-english') {
      // Nhờ trình phát tải phụ đề tiếng Anh (ưu tiên làm tay, sau đó tự động)
      const p = player();
      let ok = false;
      try {
        p.loadModule && p.loadModule('captions');
        const info = tracks();
        const en = info.tracks.find((t) => t.lang.startsWith('en') && t.kind !== 'asr') || info.tracks.find((t) => t.lang.startsWith('en'));
        if (en && p.setOption) {
          p.setOption('captions', 'track', { languageCode: en.lang, kind: en.kind === 'asr' ? 'asr' : undefined });
          ok = true;
        }
      } catch (e) { /* trả về ok=false để bên kia bấm nút CC */ }
      post({ type: 'load-english-result', reqId: d.reqId, ok });
    }
    if (d.type === 'refetch-json3' && isTT(d.url)) {
      // Gọi lại đúng URL trình phát đã dùng (cùng mã chứng thực), đổi sang fmt=json3
      try {
        const u = new URL(d.url, location.origin);
        u.searchParams.set('fmt', 'json3');
        const r = await oFetch(u.toString(), { credentials: 'include' });
        post({ type: 'timedtext', url: u.toString(), text: await r.text(), reqId: d.reqId });
      } catch (e) {
        post({ type: 'timedtext', url: d.url, text: '', reqId: d.reqId, error: String(e) });
      }
    }
  });
})();
