/* Philomath — service worker. Nơi duy nhất gọi API AI (Kyma hoặc Google Gemini).
   Dịch theo hàng đợi đi trước chỗ đang xem, lưu tiến độ sau mỗi lô, hỏi đáp, dịch trang, tính chi phí. */
importScripts('lib/core.js');
const C = self.PhiloCore;
const KYMA_DEFAULT = 'https://kymaapi.com/v1';
const base = (s) => s.apiBase || KYMA_DEFAULT; // apiBase: chỉ dùng khi kiểm thử với máy chủ giả

const DEFAULTS = {
  provider: 'kyma', key: '', model: C.DEFAULT_MODEL, geminiKey: '', geminiModel: C.PROVIDERS.gemini.defaultModel,
  display: 'bilingual', fontSize: 26, singleKeys: true,
  dub: false, dubSource: 'auto', duck: 0.15, kymaVoice: 'minimax-speech-turbo', kymaVoiceId: 'Vietnamese_kindhearted_girl',
};

/** Câu lỗi dễ hiểu từ thân lỗi (JSON) của Kyma hoặc Google Gemini */
function kymaMessage(status, body, name = 'Kyma', model = '') {
  let m = '';
  try { const j = JSON.parse(body); const e = Array.isArray(j) ? j[0]?.error : j.error; m = e?.message || j.message || ''; } catch (e) { m = String(body || '').slice(0, 120); }
  const mm = model ? ` (model ${model})` : '';
  if (status === 429) return name === 'Kyma' ? 'Kyma đang giới hạn số yêu cầu cùng lúc với tài khoản của bạn. Philomath sẽ thử lại sau vài giây.'
    : 'Google Gemini báo quá giới hạn số lần gọi của gói miễn phí. Philomath sẽ thử lại; nếu lặp lại, chờ một phút hoặc dùng Kyma.';
  if (status === 402) return 'Tài khoản Kyma hết tiền hoặc model này cần nạp tiền trước. Nạp thêm ở kymaapi.com.';
  if ((status === 400 || status === 403) && name !== 'Kyma' && /free tier|billing|quota tier/i.test(m))
    return 'Dự án Google của key này không có gói miễn phí Gemini. Tạo key ở dự án khác (hoặc tài khoản Google khác) trong Google AI Studio, bật thanh toán, hoặc dùng Kyma.';
  if (status === 401 || status === 403) return `Key ${name} không đúng hoặc đã bị khóa. Kiểm lại trong Cài đặt.${name !== 'Kyma' && m ? ' Google báo: ' + m.slice(0, 160) : ''}`;
  if (status === 404 || /not.?found|does not exist|unknown model|invalid model/i.test(m)) return `${name} không có model này${mm}. Chọn model khác trong Cài đặt.`;
  if (status >= 500) return `Máy chủ ${name} đang lỗi tạm thời${mm}. Philomath sẽ thử lại.`;
  return `${name} báo lỗi (${status})${mm}${m ? ': ' + m : ''}`;
}

/** Cấu hình gọi AI theo nhà cung cấp đang chọn. apiBase/geminiBase chỉ dùng khi kiểm thử với máy chủ giả. */
function chatCfg(s) {
  if (s.provider === 'gemini') {
    const model = s.geminiModel || C.PROVIDERS.gemini.defaultModel;
    return { provider: 'gemini', name: 'Google Gemini', base: s.geminiBase || C.PROVIDERS.gemini.base, key: s.geminiKey, model,
      fallback: model === C.PROVIDERS.gemini.defaultModel ? '' : C.PROVIDERS.gemini.defaultModel, waits: [0, 5000, 15000, 30000],
      timeout: s.reqTimeoutMs || GEMINI_TIMEOUT };
  }
  // Model người dùng chọn lỗi thì tự dùng model mặc định (đã kiểm) để vẫn dịch được
  // Dự phòng là model rẻ (lite); đang dùng chính lite thì dự phòng là model mặc định
  const model = s.model || C.DEFAULT_MODEL;
  return { provider: 'kyma', name: 'Kyma', base: base(s), key: s.key, model,
    fallback: s.fallbackModel || (model === C.BACKUP_MODEL ? C.DEFAULT_MODEL : C.BACKUP_MODEL), waits: [0, 2000, 5000],
    timeout: s.reqTimeoutMs || REQ_TIMEOUT };
}

async function getSettings() {
  const { settings, glossary } = await chrome.storage.local.get(['settings', 'glossary']);
  const s = { ...DEFAULTS, ...(settings || {}), glossary: glossary || C.DEFAULT_GLOSSARY };
  s.chat = chatCfg(s);
  return s;
}

chrome.runtime.onInstalled.addListener(async (d) => {
  chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: false }).catch(() => {});
  const { glossary } = await chrome.storage.local.get('glossary');
  // Bảng thuật ngữ mặc định cũ (giữ nguyên cả từ thông dụng) → thay bằng bảng gọn, nếu người dùng chưa sửa gì
  const isOldDefault = glossary && glossary.length === C.OLD_DEFAULT_GLOSSARY_V1.length && glossary.every((g, i) => g.src === C.OLD_DEFAULT_GLOSSARY_V1[i] && !g.vi);
  if (!glossary || isOldDefault) await chrome.storage.local.set({ glossary: C.DEFAULT_GLOSSARY });
  if (d.reason === 'install') chrome.runtime.openOptionsPage();
});

/* ---------------- Kyma ---------------- */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class KymaError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

const REQ_TIMEOUT = 150000; // một lần gọi quá 150 giây thì coi là treo, báo lỗi và thử lại
// Gemini trả lời dạng dòng chảy nên một lô bình thường xong sớm hơn nhiều; 90 giây chưa xong thì coi là treo (QA 30/11: chờ 150 giây × nhiều lần)
const GEMINI_TIMEOUT = 90000;
// Model vừa treo (5 phút) hoặc hết lượt miễn phí trong ngày (1 giờ): các lô sau dùng thẳng model dự phòng, chip ghi một lý do
// thống nhất thay vì lô báo "hết lượt", lô báo "đang lỗi" (QA 30/11)
const trouble = new Map(); // key|model → { until, why: 'slow' | 'daily' }
const SKIP_MS = { slow: 5 * 60000, daily: 60 * 60000, rate: 60000, server: 2 * 60000, bad: 2 * 60000, error: 2 * 60000 };
const troubleKey = (c, m) => `${c.provider}|${String(c.key).slice(-8)}|${m}`;
// Lý do đầu tiên được giữ suốt thời gian bỏ qua (các lô chạy song song có thể gặp lỗi khác nhau): chip không đổi câu giữa chừng.
// Riêng "hết lượt trong ngày" thì thay lý do khác, vì đó là lý do chắc chắn và kéo dài nhất.
function markTrouble(c, m, why) {
  const k = troubleKey(c, m), t = trouble.get(k), until = Date.now() + (SKIP_MS[why] || SKIP_MS.error);
  if (t && Date.now() < t.until && !(why === 'daily' && t.why !== 'daily')) { t.until = Math.max(t.until, until); return; }
  trouble.set(k, { until, why });
}
function troubleOf(c, m) { const t = trouble.get(troubleKey(c, m)); return t && Date.now() < t.until ? t.why : ''; }

// Chrome tắt service worker khi 30 giây không có sự kiện / lệnh API nào (kể cả lúc đang chờ AI trả lời hay đang chờ thử lại).
// Còn việc gọi AI thì cứ 20 giây gọi một lệnh API nhẹ để Chrome không tắt giữa chừng (lỗi "đứng yên không báo gì", QA 28/11).
let aliveN = 0, aliveTimer = null;
function holdAlive() { if (aliveN++ === 0) aliveTimer = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 20000); }
function releaseAlive() { if (--aliveN <= 0) { aliveN = 0; clearInterval(aliveTimer); aliveTimer = null; } }

// Đọc câu trả lời dạng dòng chảy (SSE) và ghép lại như câu trả lời thường. Chrome tắt service worker khi một
// fetch() chờ quá 30 giây mới có câu trả lời; dòng chảy có phản hồi ngay nên câu dịch dài không bị cắt ngang.
async function readSSE(r) {
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = '', text = '', finish = '', model = '', usage = null;
  const eat = (line) => {
    line = line.trim();
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let j; try { j = JSON.parse(data); } catch (e) { return; }
    const ch = j.choices?.[0];
    if (ch?.delta?.content) text += ch.delta.content;
    else if (ch?.message?.content) text += ch.message.content;
    if (ch?.finish_reason) finish = ch.finish_reason;
    if (j.model) model = j.model;
    if (j.usage) usage = j.usage;
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf(String.fromCharCode(10))) >= 0) { eat(buf.slice(0, i)); buf = buf.slice(i + 1); }
  }
  eat(buf + dec.decode());
  return { model, usage, choices: [{ message: { content: text }, finish_reason: finish }] };
}

async function kymaChat(...a) {
  holdAlive();
  try { return await kymaChatOnce(...a); } finally { releaseAlive(); }
}

async function kymaChatOnce(s, messages, { model, max_tokens = 12000, json = false, noFallback = false, onWait = null, cancel = null } = {}) {
  const c = s.chat || chatCfg(s);
  const stream = c.provider === 'gemini'; // Kyma: giữ câu trả lời thường (cần usage.cost để tính phí)
  if (!c.key) throw new KymaError(`Chưa nhập key ${c.name}. Mở Cài đặt của Philomath để dán key.`, 401);
  let models = [model || c.model, noFallback ? '' : c.fallback].filter((m, i, a) => m && a.indexOf(m) === i);
  const wanted = models[0];
  // Model vừa treo / vừa hết lượt trong ngày: dùng thẳng model dự phòng, không để lô nào cũng chờ rồi mới chuyển
  const skipWhy = models.length > 1 ? troubleOf(c, wanted) : '';
  if (skipWhy) models = models.slice(1);
  let lastErr;
  const dailyHit = new Set(); // chỉ coi là "hết lượt trong ngày" khi mọi model đều hết, không phải chỉ model cuối
  for (const m of models) {
    for (const wait0 of c.waits) {
      // Nhà cung cấp gợi ý thời gian chờ ("retry in 39s" / Retry-After) thì chờ đủ lâu, tối đa 60 giây
      const wait = wait0 ? Math.max(wait0, Math.min(60000, lastErr?.retryMs || 0)) : 0;
      if (wait) {
        // Đang chờ vì nhà cung cấp giới hạn số lần gọi (429): báo cho người dùng thay vì đứng yên
        if (onWait && lastErr?.status === 429) try { onWait(Math.round(wait / 1000), c.name); } catch (e) { /* bỏ qua */ }
        await sleep(wait);
      }
      // Người dùng đã tắt VI / bấm "Dịch lại": không gửi thêm yêu cầu nào cho lượt này
      if (cancel?.()) throw new KymaError('Đã dừng', 499);
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), c.timeout || REQ_TIMEOUT);
      try {
        const r = await fetch(`${c.base}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${c.key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: m, messages, max_tokens, temperature: 0.2, ...(stream ? { stream: true } : {}) }),
          signal: ac.signal,
        });
        const streamed = stream && r.ok && /event-stream/i.test(r.headers.get('content-type') || '');
        const sse = streamed ? await readSSE(r) : null;
        const body = streamed ? '' : await r.text();
        clearTimeout(timer);
        if (r.status === 401 || r.status === 403) throw new KymaError(kymaMessage(r.status, body, c.name), r.status);
        // Google trả 400 (không phải 401) khi key sai: dừng ngay, không thử lại cả video
        if (r.status === 400 && /API_KEY_INVALID|API key not valid/i.test(body)) throw new KymaError(`Key ${c.name} không đúng. Kiểm lại trong Cài đặt.`, 401);
        if (r.status === 402) throw new KymaError(kymaMessage(402, body, c.name), 402);
        if (r.status === 429 || r.status >= 500) {
          lastErr = new KymaError(kymaMessage(r.status, body, c.name, m), r.status);
          const hint = Number(r.headers.get('retry-after')) || Number((body.match(/retry in (\d+(?:\.\d+)?)\s*s/i) || [])[1]) || 0;
          if (hint) lastErr.retryMs = hint * 1000;
          // Hết lượt gọi trong ngày (gói miễn phí Gemini): chờ vài giây không ích gì, sang model dự phòng ngay
          if (r.status === 429 && c.provider === 'gemini' && /per.?day|daily/i.test(body)) {
            lastErr = new KymaError(`${c.name} báo đã hết lượt gọi miễn phí trong ngày của model ${m}. Chọn model khác trong Cài đặt, chờ sang ngày mai, hoặc dùng Kyma.`, 429);
            lastErr.daily = true;
            dailyHit.add(m);
            markTrouble(c, m, 'daily');
            break;
          }
          continue;
        }
        // Lỗi khác (model không có, tham số không nhận…): chuyển ngay sang model dự phòng, không chờ
        if (!r.ok) { lastErr = new KymaError(kymaMessage(r.status, body, c.name, m), r.status); break; }
        const d = sse || JSON.parse(body);
        const text = d.choices?.[0]?.message?.content || '';
        if (!text.trim()) { lastErr = new KymaError(`${c.name} trả về rỗng (model ${m}${d.choices?.[0]?.finish_reason ? ', ' + d.choices[0].finish_reason : ''})`, 0); continue; }
        const cost = Number(d.usage?.cost || 0);
        await addUsage(cost); // tính phí trước: JSON hỏng vẫn đã tốn tiền
        const data = json ? C.parseJsonLoose(text) : null; // JSON hỏng → ném lỗi → thử lại
        let fallback = null; // đã phải dùng model dự phòng: báo lên chip / thanh nổi, không chỉ trong Cài đặt
        if (m !== wanted) { noteFallback(wanted, m, lastErr || `${wanted} vừa không trả lời`); if (!skipWhy) markTrouble(c, wanted, errWhy(lastErr)); fallback = { wanted, used: m, why: troubleOf(c, wanted) || skipWhy || errWhy(lastErr) }; }
        // Có nhà cung cấp không báo lỗi với tên model lạ mà lặng lẽ trả lời bằng model khác: vẫn ghi lại để báo
        else if (d.model && !sameModel(m, d.model)) noteFallback(m, d.model, `${c.name} không có model ${m} nên đã trả lời bằng ${d.model}`);
        return { text, cost, model: m, data, fallback };
      } catch (e) {
        clearTimeout(timer);
        if (e instanceof KymaError && [401, 402, 403].includes(e.status)) throw e;
        if (e?.name !== 'AbortError') { lastErr = e; continue; }
        lastErr = new KymaError(`${c.name} không trả lời sau ${Math.round((c.timeout || REQ_TIMEOUT) / 1000)} giây (model ${m}). Philomath sẽ thử lại.`, 0);
        lastErr.slow = true;
        markTrouble(c, m, 'slow');
        // Model treo: còn model dự phòng thì chuyển sang ngay, không chờ thêm mấy lượt nữa (mỗi lượt cả phút)
        if (m !== models[models.length - 1]) break;
      }
    }
  }
  if (lastErr?.daily && dailyHit.size < models.length) lastErr.daily = false; // model khác chỉ lỗi tạm: chưa phải dừng hẳn
  throw lastErr || new KymaError(`Không gọi được ${c.name}`, 0);
}

// So tên model đã gửi với tên nhà cung cấp trả về (bỏ tiền tố "google/", "models/"; cho phép hậu tố phiên bản)
function sameModel(a, b) {
  const n = (x) => String(x).toLowerCase().split('/').pop();
  const x = n(a), y = n(b);
  return x === y || y.startsWith(x) || x.startsWith(y);
}

// Câu ngắn báo trên chip / thanh nổi khi lượt dịch phải dùng model dự phòng
// Lý do model chính không dùng được, theo đúng lỗi thật
function errWhy(e) {
  if (e?.daily) return 'daily';
  if (e?.slow) return 'slow';
  if (e?.status === 429) return 'rate';
  if (e?.status >= 500) return 'server';
  // Trả về rỗng / JSON hỏng / dòng chảy bị cắt: model có trả lời nhưng không dùng được
  if (!(e instanceof KymaError) || !e.status) return 'bad';
  return 'error';
}
const WHY_TEXT = { daily: 'hết lượt miễn phí hôm nay', slow: 'trả lời quá chậm', rate: 'đang bị giới hạn số lần gọi', server: 'đang lỗi tạm thời', bad: 'trả lời không dùng được', error: 'báo lỗi' };
function fallbackNote(fb) {
  if (!fb) return '';
  return `${fb.wanted} ${WHY_TEXT[fb.why] || WHY_TEXT.error}, đang dịch bằng ${fb.used}`;
}

// Model người dùng chọn bị lỗi nên đã dùng model dự phòng: ghi lại để Cài đặt báo cho người dùng
function noteFallback(wanted, used, err) {
  chrome.storage.local.set({ modelFallback: { wanted, used, error: String(err?.message || err || ''), at: Date.now() } }).catch(() => {});
}

let usageQ = Promise.resolve(); // cộng phí lần lượt: hai lô xong cùng lúc không ghi đè nhau
function addUsage(usd) {
  if (!usd) return Promise.resolve();
  usageQ = usageQ.then(async () => {
    const k = 'usage:' + new Date().toISOString().slice(0, 7);
    const { [k]: u } = await chrome.storage.local.get(k);
    await chrome.storage.local.set({ [k]: { usd: (u?.usd || 0) + usd, calls: (u?.calls || 0) + 1 } });
  }).catch(() => {});
  return usageQ;
}

/* ---------------- Dịch video: hàng đợi ---------------- */

const jobs = new Map(); // videoId → job
const recKey = (videoId) => `transcript:yt:${videoId}`;

async function loadRecord(videoId) {
  const k = recKey(videoId);
  const rec = (await chrome.storage.local.get(k))[k] || null;
  // Bản lưu của phiên bản cũ: chỉnh lại mốc giờ (câu ngắn đủ 1 giây) và bỏ từ đệm, không phải dịch lại
  if (rec?.sents?.length) C.fixTimings(rec.sents);
  if (rec?.vi) for (const id of Object.keys(rec.vi)) {
    rec.vi[id] = C.cleanVi(rec.vi[id]);
    if (!C.goodVi(rec.vi[id])) { delete rec.vi[id]; rec.complete = false; } // bản lưu mất dấu / lẫn chữ Trung: dịch lại câu đó
  }
  return rec;
}
async function saveRecord(job) {
  await chrome.storage.local.set({
    [recKey(job.videoId)]: {
      videoId: job.videoId, title: job.title, sents: job.sents, vi: job.vi, ctx: job.ctx, model: job.model,
      cost: job.cost, updatedAt: Date.now(), complete: Object.keys(job.vi).length >= job.sents.length,
    },
  });
}

function notify(job, msg) {
  if (job.dead) return;
  // Tab đã rời trang (F5, sang trang khác): bỏ tab đó; không còn tab nào xem thì dừng, không dịch tốn tiền cho ai
  for (const tabId of job.tabs) chrome.tabs.sendMessage(tabId, msg).catch(() => { job.tabs.delete(tabId); if (!job.tabs.size) job.stopped = true; });
  chrome.runtime.sendMessage(msg).catch(() => {});
}

const creating = new Map(); // videoId → lời hứa tạo job: hai lệnh start cùng lúc dùng chung một job
async function startJob({ videoId, title, sents, position }, tabId) {
  const s = await getSettings();
  let job = jobs.get(videoId);
  if (job && !job.sents.length && sents?.length) { job.stopped = true; job.dead = true; jobs.delete(videoId); job = null; } // job rỗng cũ: thay
  if (!job) {
    if (!creating.has(videoId)) creating.set(videoId, (async () => {
      const rec = await loadRecord(videoId);
      const sn = rec?.sents?.length ? rec.sents : (sents || []);
      if (!sn.length) return null; // chưa có câu nào (trang còn đang lấy phụ đề): không tạo job rỗng
      const j = {
        videoId, title: title || rec?.title || '', sents: sn, vi: rec?.vi || {},
        ctx: rec?.ctx || null, model: s.chat.model, cost: rec?.cost || 0, position: position || 0, inflight: new Set(),
        tabs: new Set(), running: 0, stopped: false, error: null, startedAt: Date.now(),
      };
      jobs.set(videoId, j);
      return j;
    })().finally(() => creating.delete(videoId)));
    job = await creating.get(videoId);
    if (!job) return { ok: false, error: 'Chưa có phụ đề để dịch.' };
  }
  job.stopped = false;
  job.fatal = false;
  job.gaveUp = new Set(); // bật VI lại thì cho các câu từng bỏ cuộc một cơ hội nữa
  job.position = position ?? job.position;
  if (tabId) job.tabs.add(tabId);
  const total = job.sents.length;
  const done = Object.keys(job.vi).length;
  notify(job, { type: 'philo:batch', videoId, items: Object.entries(job.vi).map(([id, vi]) => ({ id: Number(id), vi })), done, total, cached: done > 0 });
  if (done >= total) { notify(job, { type: 'philo:status', videoId, state: 'done', done, total, cost: job.cost }); return { ok: true, cached: true, done, total, sents: job.sents }; }
  pump(job);
  return { ok: true, done, total, sents: job.sents };
}

function doneOrInflight(job) {
  const set = new Set([...job.inflight, ...(job.gaveUp || [])]);
  for (const id of Object.keys(job.vi)) set.add(Number(id));
  return set;
}

async function ensureContext(job, s) {
  if (job.ctx || job.ctxPromise || job.ctxTried) return job.ctxPromise;
  job.ctxTried = true;
  const onWait = (sec, name) => notify(job, { type: 'philo:status', videoId: job.videoId, state: 'wait', sec, name });
  job.ctxPromise = kymaChat(s, C.contextMessages(job.title, job.sents), { max_tokens: 6000, json: true, onWait, cancel: () => job.dead })
    .then((r) => { job.ctx = r.data; job.cost += r.cost; })
    .catch(() => { job.ctx = null; })
    .finally(() => { job.ctxPromise = null; });
  return job.ctxPromise;
}

const CONCURRENCY = 2;

async function pump(job) {
  const s = await getSettings();
  // Lô đầu chạy song song với bước rút ngữ cảnh (chỉ dùng bảng thuật ngữ); các lô sau chờ ngữ cảnh.
  const ctxP = ensureContext(job, s);
  while (job.running < CONCURRENCY && !job.stopped) {
    const firstWave = !job.ctx && Object.keys(job.vi).length === 0 && job.inflight.size === 0;
    // Chờ ngữ cảnh tối đa 25 giây kể từ lúc bắt đầu: model chậm thì vẫn dịch tiếp, không để video chỉ hiện "…" cả phút
    if (!firstWave && !job.ctx && ctxP) {
      const left = (job.ctxWaitUntil ||= Date.now() + 25000) - Date.now();
      if (left > 0) await Promise.race([ctxP, sleep(left)]);
      if (job.running >= CONCURRENCY || job.stopped) break;
    }
    const batch = C.nextBatch(job.sents, doneOrInflight(job), job.position, 40, 10);
    if (!batch.length) break;
    batch.forEach((b) => job.inflight.add(b.id));
    job.running++;
    runBatch(job, s, batch).finally(() => {
      job.running--;
      batch.forEach((b) => job.inflight.delete(b.id));
      if (!job.stopped) pump(job);
      const done = Object.keys(job.vi).length;
      if (done + (job.gaveUp?.size || 0) >= job.sents.length && job.running === 0) {
        notify(job, { type: 'philo:status', videoId: job.videoId, state: 'done', done, total: job.sents.length, cost: job.cost, missing: job.gaveUp?.size || 0 });
      }
    });
  }
}

async function runBatch(job, s, batch) {
  let todo = batch;
  for (let attempt = 0; attempt < 3 && todo.length && !job.stopped; attempt++) {
    const first = todo[0];
    const i = job.sents.findIndex((x) => x.id === first.id);
    const prev = job.sents.slice(Math.max(0, i - 3), i).filter((x) => job.vi[x.id]).map((x) => ({ src: x.src, vi: job.vi[x.id] }));
    try {
      // Nhà cung cấp bắt chờ (429): báo lên chip trên video thay vì đứng yên không nói gì
      const onWait = (sec, name) => notify(job, { type: 'philo:status', videoId: job.videoId, state: 'wait', sec, name });
      const r = await kymaChat(s, C.translateMessages({ title: job.title, ctx: job.ctx, glossary: s.glossary, prev, batch: todo }), { json: true, onWait, cancel: () => job.stopped || job.dead });
      job.cost += r.cost;
      job.model = r.model; // model thật đã dịch (kể cả khi phải dùng model dự phòng), để tên file phụ đề ghi đúng
      const { map, missing } = C.mergeTranslations(todo, r.data, { strict: attempt < 2, video: true });
      Object.assign(job.vi, map);
      const items = Object.entries(map).map(([id, vi]) => ({ id: Number(id), vi }));
      notify(job, { type: 'philo:batch', videoId: job.videoId, items, done: Object.keys(job.vi).length, total: job.sents.length, cost: job.cost, fallback: fallbackNote(r.fallback) });
      todo = todo.filter((x) => missing.includes(x.id));
      job.error = null;
    } catch (e) {
      if (e instanceof KymaError && e.status === 499) break; // lượt này đã bị dừng: im lặng thoát, không đè câu báo lỗi thật
      job.error = e.message;
      // Lỗi key / hết tiền / hết lượt trong ngày: thử lại không ích gì, dừng và để câu báo lỗi đứng yên trên video
      const fatal = e instanceof KymaError && ([401, 402, 403].includes(e.status) || e.daily);
      notify(job, { type: 'philo:status', videoId: job.videoId, state: 'error', error: e.message, fatal });
      if (fatal) { job.stopped = true; job.fatal = true; break; }
    }
  }
  // Hết 3 lần mà vẫn thiếu (model bỏ câu, trả bản lỗi, hay mạng lỗi): không cho hàng đợi lấy lại mãi, tránh gọi tốn phí không dừng
  if (todo.length && !job.stopped) {
    job.gaveUp ||= new Set(); todo.forEach((x) => job.gaveUp.add(x.id));
    notify(job, { type: 'philo:status', videoId: job.videoId, state: 'skipped', skipped: job.gaveUp.size });
  }
  if (!job.dead) await saveRecord(job); // job đã bị "Dịch lại" xóa thì không ghi đè bản mới
}

/* ---------------- Dịch trang ---------------- */

const pages = new Map(); // url → {title, src: {id: text}, vi: {id: text}}
const pageKey = (url) => 'page:' + url.split('#')[0];
// Bản lưu trang trước 0.1.1 có thể lệch (chữ gốc mới, bản dịch cũ) nên không dùng lại
const PAGE_CACHE_V = 2;
async function savePage(url, p) {
  if (p.dead) return;
  const ids = Object.keys(p.src).map(Number).sort((a, b) => a - b);
  await chrome.storage.local.set({ [pageKey(url)]: { v: PAGE_CACHE_V, url, title: p.title, blocks: ids.map((i) => p.src[i]), ids, vi: p.vi, updatedAt: Date.now() } });
}
async function resetPage(url) {
  const old = pages.get(url.split('#')[0]);
  if (old) old.dead = true; // lượt dịch đang chạy của bản cũ không ghi đè nữa
  pages.delete(url.split('#')[0]);
  await chrome.storage.local.remove(pageKey(url));
  return { ok: true };
}
const pageRunning = new Map(); // url → số lượt dịch đang chạy (trang hỏi để biết service worker có bị Chrome tắt giữa chừng không)
async function translatePage(msg, tabId) {
  const k = msg.url.split('#')[0];
  pageRunning.set(k, (pageRunning.get(k) || 0) + 1);
  try { return await translatePageRun(msg, tabId); } finally {
    const n = (pageRunning.get(k) || 1) - 1;
    if (n > 0) pageRunning.set(k, n); else pageRunning.delete(k);
  }
}
async function translatePageRun({ url, title, blocks }, tabId) {
  const s = await getSettings();
  const k = url.split('#')[0];
  let p = pages.get(k);
  if (!p) {
    let cached = (await chrome.storage.local.get(pageKey(url)))[pageKey(url)];
    if (cached && cached.v !== PAGE_CACHE_V) cached = null;
    p = { title, src: {}, vi: cached?.vi || {} };
    if (cached?.ids) cached.ids.forEach((id, i) => { p.src[id] = cached.blocks[i]; });
    pages.set(k, p);
  }
  p.title = title || p.title;
  const send = (items) => chrome.tabs.sendMessage(tabId, { type: 'philo:page-batch', items }).catch(() => {});
  // So với chữ gốc đã lưu TRƯỚC khi cập nhật: cách tách đoạn đổi thì bỏ bản dịch cũ của đoạn đó;
  // bản dịch đã lưu mà lẫn chữ Trung/Nhật/Hàn hoặc mất dấu cũng dịch lại
  const fresh = (b) => C.goodVi(p.vi[b.id]) && p.src[b.id] === b.src;
  const have = blocks.filter(fresh);
  const todo = blocks.filter((b) => !fresh(b));
  for (const b of todo) { if (p.src[b.id] !== b.src) delete p.vi[b.id]; p.src[b.id] = b.src; }
  if (have.length) send(have.map((b) => ({ id: b.id, vi: p.vi[b.id] })));
  const failedIds = [];
  let fatal = null; // lỗi key / hết tiền: dừng cả lượt, giữ nguyên câu báo lỗi thật
  const onWait = (sec, name) => { if (!p.dead) chrome.tabs.sendMessage(tabId, { type: 'philo:page-wait', sec, name }).catch(() => {}); };
  const markFailed = (ids) => { if (ids.length && !p.dead) chrome.tabs.sendMessage(tabId, { type: 'philo:page-failed', ids }).catch(() => {}); };
  const chunks = C.pageChunks(todo);
  for (let ci = 0; ci < chunks.length; ci++) {
    if (!(await chrome.tabs.get(tabId).catch(() => null))) return { ok: false, error: 'stopped' }; // tab đã đóng: không dịch tiếp tốn phí
    let batch = chunks[ci];
    try {
      // Lần 1 dịch cả lô; đoạn bị thiếu, mất dấu hoặc lẫn chữ Trung thì dịch lại theo nhóm nhỏ 5 đoạn, rồi từng đoạn một
      for (let attempt = 0; attempt < 3 && batch.length; attempt++) {
        const size = [batch.length, 5, 1][attempt];
        const left = [];
        for (let j = 0; j < batch.length; j += size) {
          const group = batch.slice(j, j + size);
          const r = await kymaChat(s, C.pageMessages({ title: p.title, glossary: s.glossary, blocks: group }), { json: true, onWait, cancel: () => p.dead });
          if (r.fallback && !p.dead) chrome.tabs.sendMessage(tabId, { type: 'philo:page-note', note: fallbackNote(r.fallback) }).catch(() => {});
          const { map, missing } = C.mergeTranslations(group.map((b) => ({ id: b.id })), r.data, { strict: attempt < 2 });
          if (p.dead) return { ok: false, error: 'stopped' };
          Object.assign(p.vi, map);
          send(Object.entries(map).map(([id, v]) => ({ id: Number(id), vi: v })));
          left.push(...group.filter((b) => missing.includes(b.id)));
        }
        batch = left;
      }
      // Đánh dấu ngay các đoạn hỏng của lô này (không đợi cả bài xong) để người dùng bấm dịch lại riêng đoạn đó
      failedIds.push(...batch.map((b) => b.id));
      markFailed(batch.map((b) => b.id));
      await savePage(url, p);
    } catch (e) {
      if (p.dead) return { ok: false, error: 'stopped' };
      const ids = batch.filter((b) => !C.goodVi(p.vi[b.id])).map((b) => b.id);
      failedIds.push(...ids); markFailed(ids);
      if (e instanceof KymaError && ([401, 402, 403].includes(e.status) || e.daily)) {
        // Các lô chưa chạy cũng cần đường thử lại sau khi người dùng sửa key / nạp tiền
        const rest = chunks.slice(ci + 1).flat().map((b) => b.id);
        failedIds.push(...rest); markFailed(rest);
        fatal = e.message;
        break;
      }
      chrome.tabs.sendMessage(tabId, { type: 'philo:page-error', error: e.message }).catch(() => {});
    }
  }
  if (p.dead) return { ok: false, error: 'stopped' };
  await savePage(url, p);
  if (fatal) chrome.tabs.sendMessage(tabId, { type: 'philo:page-error', error: fatal }).catch(() => {});
  else if (failedIds.length) chrome.tabs.sendMessage(tabId, { type: 'philo:page-error', failedOnly: true, error: `${failedIds.length} đoạn chưa dịch được. Bấm "Thử lại" dưới đoạn đó hoặc "Thử lại đoạn lỗi" trên thanh này, hoặc chọn model khác trong Cài đặt.` }).catch(() => {});
  return { ok: !fatal, error: fatal || undefined };
}

/* ---------------- Hỏi đáp ---------------- */

async function ask({ kind, videoId, url, question, history }) {
  const s = await getSettings();
  let args;
  if (kind === 'page') {
    const rec = (await chrome.storage.local.get(pageKey(url)))[pageKey(url)];
    if (!rec) return { ok: false, error: 'Chưa có nội dung trang. Bấm "Dịch trang này" trước.' };
    args = { kind, title: rec.title, blocks: rec.blocks, question, history };
  } else if (arguments[0].listenTabId != null && listens.get(arguments[0].listenTabId)) {
    const j = listens.get(arguments[0].listenTabId);
    args = { kind: 'video', title: j.title, sents: j.sents, question, history };
  } else {
    const rec = jobs.get(videoId) || (await loadRecord(videoId));
    if (!rec?.sents?.length) return { ok: false, error: 'Chưa có lời thoại. Bấm "Dịch video này" trước.' };
    args = { kind: 'video', title: rec.title, sents: rec.sents, question, history };
  }
  const r = await kymaChat(s, C.qaMessages(args), { max_tokens: 8000 });
  return { ok: true, answer: r.text.trim(), cost: r.cost };
}

/* ---------------- Giọng đọc qua Kyma (khi trình duyệt không có giọng Việt) ---------------- */

// Kyma không xếp hàng yêu cầu giọng đọc (quá giới hạn là trả 429 ngay), nên gửi từng câu một.
let ttsChain = Promise.resolve();
function ttsKyma(msg) {
  const run = ttsChain.then(() => ttsOnce(msg), () => ttsOnce(msg));
  ttsChain = run.catch(() => {});
  return run;
}
async function ttsOnce({ text }) {
  const s = await getSettings();
  if (!s.key) return { ok: false, error: 'Chưa nhập key Kyma. Mở Cài đặt để dán key.' };
  // Máy chủ giọng Turbo lỗi (5xx) thì chuyển sang giọng HD cùng voice_id (cùng nhà MiniMax)
  const models = [s.kymaVoice, 'minimax-speech-hd'].filter((m, i, a) => m && a.indexOf(m) === i);
  let last = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const model = last && last.status >= 500 ? models[models.length - 1] : models[0];
    let r;
    try {
      r = await fetch(`${base(s)}/audio/speech`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${s.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, input: text, voice_id: s.kymaVoiceId, response_format: 'mp3_22050_32' }),
      });
    } catch (e) { last = { status: 0, code: 'network', message: String(e.message || e), model }; await sleep(2000); continue; }
    if (!r.ok) {
      const body = await r.text();
      let code = '', message = '';
      try { const j = JSON.parse(body); code = j.error?.code || ''; message = j.error?.message || ''; } catch (e) { message = body.slice(0, 160); }
      last = { status: r.status, code, message, model, at: new Date().toISOString() };
      chrome.storage.local.set({ ttsLastError: last }).catch(() => {}); // để chẩn đoán (không chứa key)
      if (r.status === 429 || r.status >= 500) { await sleep(Math.min(8, Number(r.headers.get('retry-after') || 3)) * 1000); continue; }
      return { ok: false, error: 'Giọng đọc Kyma: ' + kymaMessage(r.status, body) };
    }
    const buf = new Uint8Array(await r.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    await addUsage(Number(r.headers.get('x-kyma-cost-usd') || 0));
    return { ok: true, audio: 'data:audio/mpeg;base64,' + btoa(bin) };
  }
  const why = !last ? 'không rõ lỗi'
    : last.status === 429 ? `Kyma báo quá giới hạn số yêu cầu giọng đọc cùng lúc (429${last.code ? ', ' + last.code : ''})`
    : last.status >= 500 ? `máy chủ giọng đọc của Kyma đang lỗi (mã ${last.status})`
    : `không kết nối được Kyma (${last.message})`;
  return { ok: false, busy: true, error: `Giọng đọc Kyma chưa dùng được: ${why}. Philomath tạm dùng giọng của trình duyệt nếu có.` };
}

/* ---------------- Nghe và dịch tab (video không phụ đề) ---------------- */

const listens = new Map(); // tabId → {title, url, sents, vi, ctx, active, cost, lag}

async function ensureOffscreen() {
  const has = await chrome.offscreen.hasDocument?.();
  if (!has) await chrome.offscreen.createDocument({ url: 'src/offscreen.html', reasons: ['USER_MEDIA'], justification: 'Thu âm thanh tab để chép lời và dịch sang tiếng Việt' });
}

async function listenStart({ tabId, streamId, title, url, testAudioUrl }) {
  const s = await getSettings();
  if (!s.key) return { ok: false, error: s.provider === 'gemini'
    ? 'Nghe và dịch cần thêm key Kyma (để chép lời từ âm thanh). Mở Cài đặt, dán key Kyma; phần dịch vẫn dùng Google Gemini.'
    : 'Chưa nhập key Kyma. Mở Cài đặt để dán key.' };
  if (!s.chat.key) return { ok: false, error: `Chưa nhập key ${s.chat.name}. Mở Cài đặt để dán key.` };
  await ensureOffscreen();
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['src/listen-overlay.js'] });
  } catch (e) { /* trang không cho chèn: vẫn xem được trong khung học */ }
  listens.set(tabId, { title, url, sents: [], vi: {}, ctx: null, active: true, cost: 0, lag: null, chunks: 0 });
  const r = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'listen-start', tabId, streamId, testAudioUrl: streamId ? undefined : testAudioUrl });
  if (!r?.ok) { listens.get(tabId).active = false; return { ok: false, error: r?.error || 'Không thu được âm thanh' }; }
  return { ok: true };
}

async function listenStop(tabId) {
  const job = listens.get(tabId);
  if (job) job.active = false;
  await chrome.runtime.sendMessage({ target: 'offscreen', type: 'listen-stop', tabId }).catch(() => {});
  chrome.tabs.sendMessage(tabId, { type: 'philo:listen-stopped' }).catch(() => {});
  if (![...listens.values()].some((j) => j.active)) chrome.offscreen.closeDocument().catch(() => {});
  return { ok: true };
}

async function transcribe(s, b64, mime) {
  const bin = atob(b64);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  for (const wait of [0, 2000]) {
    if (wait) await sleep(wait);
    const fd = new FormData();
    fd.append('file', new Blob([buf], { type: mime }), 'chunk.webm');
    fd.append('model', s.sttModel || 'whisper-v3-turbo');
    fd.append('language', 'en');
    fd.append('response_format', 'verbose_json');
    const r = await fetch(`${base(s)}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${s.key}` }, body: fd });
    if (r.status === 429 || r.status >= 500) continue;
    if (!r.ok) throw new KymaError('Chép lời: ' + kymaMessage(r.status, await r.text()), r.status);
    const d = await r.json();
    await addUsage(Number(d.usage?.cost || r.headers.get('x-kyma-cost-usd') || 0));
    return d;
  }
  throw new KymaError('Kyma chép lời đang bận', 503);
}

async function listenChunk(msg) {
  const job = listens.get(msg.tabId);
  if (!job || !job.active) return;
  const s = await getSettings();
  try {
    const d = await transcribe(s, msg.b64, msg.mime);
    const segs = (d.segments && d.segments.length ? d.segments : [{ start: 0, end: msg.durSec, text: d.text || '' }])
      .map((g) => ({ start: g.start, end: g.end, text: String(g.text || '').trim() }))
      .filter((g) => g.text && !/^\[.*\]$/.test(g.text) && !/^(you|thank you\.?|\.+)$/i.test(g.text));
    if (!segs.length) return;
    const batch = segs.map((g) => ({ id: job.sents.length + 1 + segs.indexOf(g), start: msg.startSec + g.start, end: msg.startSec + g.end, heardAt: msg.capturedAt + g.start * 1000, src: g.text }));
    job.sents.push(...batch);
    job.chunks++;
    // Ngữ cảnh cuốn chiếu: cập nhật sau mỗi 6 đoạn đã nghe
    if (job.chunks % 6 === 0) {
      kymaChat(s, C.contextMessages(job.title, job.sents.slice(-80)), { max_tokens: 6000, json: true }).then((r) => { job.ctx = r.data; job.cost += r.cost; }).catch(() => {});
    }
    const prev = job.sents.slice(-batch.length - 4, -batch.length).filter((x) => job.vi[x.id]).map((x) => ({ src: x.src, vi: job.vi[x.id] }));
    const r = await kymaChat(s, C.translateMessages({ title: job.title, ctx: job.ctx, glossary: s.glossary, prev, batch }), { json: true });
    job.cost += r.cost;
    const { map } = C.mergeTranslations(batch, r.data);
    Object.assign(job.vi, map);
    // Hiện từng câu cách nhau đúng như lúc nói
    const t0 = batch[0].start;
    if (!job.active) return;
    batch.forEach((x) => setTimeout(() => {
      if (!job.active) return;
      job.lag = (Date.now() - x.heardAt) / 1000;
      chrome.tabs.sendMessage(msg.tabId, { type: 'philo:listen-line', src: x.src, vi: job.vi[x.id] || '', lag: job.lag }).catch(() => {});
    }, Math.max(0, (x.start - t0) * 1000)));
    chrome.runtime.sendMessage({ type: 'philo:listen-update', tabId: msg.tabId }).catch(() => {});
  } catch (e) {
    chrome.tabs.sendMessage(msg.tabId, { type: 'philo:listen-line', src: '', vi: 'Lỗi: ' + e.message, lag: null }).catch(() => {});
    if (e instanceof KymaError && ([401, 402, 403].includes(e.status) || e.daily)) listenStop(msg.tabId);
  }
}

/* ---------------- Phím tắt (đổi phím ở chrome://extensions/shortcuts) ---------------- */

const isWatchUrl = (u) => /^https:\/\/www\.youtube\.com\/watch/.test(u || '');
async function handleCommand(cmd, tab) {
  // Khung học phải mở ngay trong lúc người dùng vừa bấm phím (Chrome không cho mở sau một bước chờ)
  if ((cmd === 'panel' || cmd === 'listen') && tab?.id) chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
  if (cmd === 'panel' && tab?.id) return;
  if (cmd === 'options') return chrome.runtime.openOptionsPage();
  tab ||= (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab?.id) return;
  if (cmd === 'panel') return chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
  if (cmd === 'selection') return translateSelection(tab);
  if (cmd === 'listen') return listenCommand(tab);
  const yt = /^https:\/\/www\.youtube\.com\//.test(tab.url || '');
  if (cmd === 'translate') {
    if (isWatchUrl(tab.url)) return chrome.tabs.sendMessage(tab.id, { type: 'philo:toggle' }).catch(() => {});
    if (yt || !/^https?:/.test(tab.url || '')) return;
    // Bài viết: lần đầu chèn script dịch trang; đã có thì script tự ẩn/hiện bản dịch (giống nút trong popup)
    try {
      await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ['src/page.css'] });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/lib/core.js', 'src/page.js'] });
    } catch (e) { /* trang không cho chạy script (chrome://, cửa hàng tiện ích) */ }
    return;
  }
  if (cmd === 'mode') return chrome.tabs.sendMessage(tab.id, { type: yt ? 'philo:mode' : 'philo:page-mode' }).catch(() => {});
  if (cmd === 'repeat' && yt) return chrome.tabs.sendMessage(tab.id, { type: 'philo:repeat' }).catch(() => {});
}

// Phím đang đặt cho từng lệnh (người dùng có thể đã đổi hoặc để trống): để giao diện trong trang ghi đúng phím
async function shortcuts() {
  const out = {};
  for (const c of (await chrome.commands?.getAll?.().catch(() => [])) || []) if (c.name && c.shortcut) out[c.name] = c.shortcut;
  return out;
}

// Phím "Nghe và dịch tab này": đang nghe thì dừng, chưa nghe thì bắt đầu (cần key Kyma)
async function listenCommand(tab) {
  if (listens.get(tab.id)?.active) return listenStop(tab.id);
  try {
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    const r = await listenStart({ tabId: tab.id, streamId, title: tab.title, url: tab.url });
    if (!r?.ok) selShow(tab.id, { err: r?.error || 'Không bắt đầu nghe được.' });
  } catch (e) { selShow(tab.id, { err: 'Không thu được âm thanh tab: ' + (e.message || e) }); }
}

/* ---------------- Dịch đoạn bôi đen (phím Alt+W) ---------------- */

const SEL_MAX = 3000; // ký tự; đoạn dài hơn thì chỉ dịch phần đầu
function selGrab() {
  // Chạy trong trang: lấy chữ đang bôi đen (kể cả trong ô nhập) và vị trí để đặt khung dịch ngay dưới
  const a = document.activeElement;
  let text = '', r = null;
  if (a && /^(TEXTAREA|INPUT)$/.test(a.tagName) && typeof a.selectionStart === 'number' && a.selectionEnd > a.selectionStart) {
    text = a.value.slice(a.selectionStart, a.selectionEnd); r = a.getBoundingClientRect();
  } else {
    const s = getSelection();
    text = String(s || '');
    if (s && s.rangeCount && text.trim()) r = s.getRangeAt(0).getBoundingClientRect();
  }
  return { text, rect: r ? { left: r.left + scrollX, top: r.top + scrollY, bottom: r.bottom + scrollY } : null };
}
function selBubble(o) {
  // Chạy trong trang: khung dịch nổi (trong shadow DOM để CSS của trang không làm vỡ). Esc, bấm ra ngoài hoặc × để đóng.
  let host = document.getElementById('philo-sel');
  if (!host) {
    host = document.createElement('div');
    host.id = 'philo-sel';
    host.attachShadow({ mode: 'open' });
    document.documentElement.appendChild(host);
    const close = (e) => {
      if (e.type === 'keydown' ? e.key !== 'Escape' : e.composedPath().includes(host)) return;
      host.remove(); removeEventListener('keydown', close, true); removeEventListener('mousedown', close, true);
    };
    addEventListener('keydown', close, true); addEventListener('mousedown', close, true);
  }
  if (o.rect) host._rect = o.rect;
  const r = host._rect;
  const W = Math.min(440, innerWidth - 24);
  const left = r ? Math.max(scrollX + 12, Math.min(r.left, scrollX + innerWidth - W - 12)) : scrollX + innerWidth - W - 16;
  const top = r ? (r.bottom - scrollY + 200 < innerHeight ? r.bottom + 8 : Math.max(scrollY + 8, r.top - 190)) : scrollY + 16;
  Object.assign(host.style, { position: 'absolute', left: left + 'px', top: top + 'px', width: W + 'px', zIndex: 2147483647 });
  const sh = host.shadowRoot;
  sh.innerHTML = '<style>.b{font:15px/1.5 "Segoe UI",Roboto,system-ui,sans-serif;background:#1f1f22;color:#f4f4f5;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.35);padding:12px 14px;border:1px solid #3a3a40}'
    + '.h{display:flex;align-items:center;gap:8px;font-size:12px;color:#f0a35e;font-weight:700;margin-bottom:6px}.h span{flex:1}.h kbd{font:11px ui-monospace,Consolas,monospace;border:1px solid #55555c;border-radius:4px;padding:0 4px;color:#d4d4d8;font-weight:400}'
    + 'button{font:12px "Segoe UI",system-ui,sans-serif;background:#2c2c31;color:#f4f4f5;border:1px solid #4a4a50;border-radius:6px;padding:2px 8px;cursor:pointer}button:hover{border-color:#f0a35e}'
    + '.s{color:#a1a1aa;font-size:12px;margin-bottom:6px;max-height:3.2em;overflow:hidden}.v{white-space:pre-wrap;max-height:300px;overflow:auto}.e{color:#ff8a80}.n{color:#a1a1aa;font-size:12px;margin-top:6px}[hidden]{display:none}</style>'
    + '<div class="b"><div class="h"><span>Philomath · dịch đoạn bôi đen</span><kbd></kbd><button class="c" hidden>Chép</button><button class="x" title="Đóng (Esc)">×</button></div><div class="s"></div><div class="v"></div><div class="n" hidden></div></div>';
  const k = sh.querySelector('kbd');
  k.textContent = o.key || ''; k.hidden = !o.key;
  sh.querySelector('.s').textContent = o.src ? (o.src.length > 160 ? o.src.slice(0, 160) + '…' : o.src) : '';
  const v = sh.querySelector('.v');
  v.textContent = o.err || o.msg || (o.loading ? 'Đang dịch…' : o.vi || '');
  v.classList.toggle('e', !!o.err);
  const n = sh.querySelector('.n');
  n.textContent = o.note || ''; n.hidden = !o.note;
  sh.querySelector('.x').onclick = () => host.remove();
  const c = sh.querySelector('.c');
  c.hidden = !o.vi;
  c.onclick = () => navigator.clipboard.writeText(o.vi).then(() => { c.textContent = 'Đã chép'; }, () => { c.textContent = 'Không chép được'; });
}
const selShow = (tabId, o) => chrome.scripting.executeScript({ target: { tabId }, func: selBubble, args: [o] }).catch(() => {});

async function translateSelection(tab) {
  if (!/^(https?|file):/.test(tab.url || '')) return;
  let sel;
  try { sel = (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: selGrab }))[0]?.result; } catch (e) { return; } // trang không cho chạy script
  const key = (await shortcuts()).selection || '';
  const src = (sel?.text || '').split(/\s+/).join(' ').trim().slice(0, SEL_MAX);
  if (!src) return selShow(tab.id, { key, msg: 'Bôi đen một đoạn chữ tiếng Anh rồi bấm lại phím này để xem bản dịch.' });
  const s = await getSettings();
  if (!C.hasChatKey(s)) return selShow(tab.id, { key, src, rect: sel.rect, err: `Chưa có key ${C.chatProviderName(s)}. Bấm biểu tượng Philomath → Cài đặt để dán key.` });
  selShow(tab.id, { key, src, rect: sel.rect, loading: true });
  try {
    const r = await kymaChat(s, [
      { role: 'system', content: ['Dịch đoạn chữ người dùng bôi đen trên một trang web từ tiếng Anh sang tiếng Việt tự nhiên, dễ hiểu, đúng ngữ cảnh chuyên ngành.', C.glossaryForPrompt(s.glossary || []), 'Giữ nguyên tên riêng, mã, đường link. Viết tiếng Việt có dấu đầy đủ. Chỉ trả về bản dịch, không giải thích.'].join(' ') },
      { role: 'user', content: src },
    ], { max_tokens: 6000 });
    selShow(tab.id, { key, src, vi: r.text.trim(), note: fallbackNote(r.fallback) });
  } catch (e) { selShow(tab.id, { key, src, err: 'Không dịch được: ' + (e.message || e) }); }
}
chrome.commands?.onCommand.addListener((cmd, tab) => { handleCommand(cmd, tab); });

/* ---------------- Tin nhắn ---------------- */

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target === 'offscreen') return; // dành cho trang ẩn
  const tabId = sender.tab?.id;
  const run = async () => {
    switch (msg.type) {
      case 'philo:start': return startJob(msg, tabId);
      case 'philo:seek': {
        const job = jobs.get(msg.videoId);
        if (!job) return { ok: false, restart: true };
        job.position = msg.position;
        if (tabId) job.tabs.add(tabId);
        if (job.stopped && !job.fatal && !job.dead) job.stopped = false; // bị dừng vì tab khác tắt / rời trang: tab này vẫn xem
        pump(job);
        return { ok: true, done: Object.keys(job.vi).length, total: job.sents.length };
      }
      case 'philo:stop': {
        // Chỉ bỏ tab vừa tắt VI; tab khác còn xem cùng video thì vẫn dịch tiếp
        const job = jobs.get(msg.videoId);
        if (job) { if (tabId) job.tabs.delete(tabId); if (!tabId || !job.tabs.size) job.stopped = true; }
        return { ok: true };
      }
      case 'philo:record': return { ok: true, rec: jobs.get(msg.videoId) ? { ...(await loadRecord(msg.videoId)), ...pick(jobs.get(msg.videoId)) } : await loadRecord(msg.videoId) };
      case 'philo:retranslate': {
        const old = jobs.get(msg.videoId);
        if (old) { old.stopped = true; old.dead = true; }
        jobs.delete(msg.videoId);
        // Giữ danh sách câu, chỉ xóa bản dịch: dịch lại không phải chờ trình phát tải lại phụ đề (YouTube thường không tải lại trong cùng trang)
        const keep = old?.sents?.length ? old : await loadRecord(msg.videoId);
        if (keep?.sents?.length) {
          await chrome.storage.local.set({ [recKey(msg.videoId)]: { videoId: msg.videoId, title: keep.title || '', sents: keep.sents, vi: {}, ctx: null, cost: 0, updatedAt: Date.now(), complete: false } });
        } else await chrome.storage.local.remove(recKey(msg.videoId));
        return { ok: true };
      }
      case 'philo:ask': return ask(msg);
      case 'philo:listen-start': return listenStart(msg);
      case 'philo:listen-stop': return listenStop(msg.tabId);
      case 'philo:listen-ended': return listenStop(msg.tabId);
      case 'philo:listen-chunk': listenChunk(msg); return { ok: true };
      case 'philo:listen-state': {
        const j = listens.get(msg.tabId);
        return j ? { ok: true, title: j.title, url: j.url, sents: j.sents, vi: j.vi, cost: j.cost, lag: j.lag, active: j.active } : { ok: false };
      }
      // Chạy nền, trả lời ngay: Chrome tắt service worker nếu một tin nhắn chờ trả lời quá 5 phút (bài dài + Gemini chậm)
      case 'philo:page': translatePage(msg, tabId).catch(() => {}); return { ok: true };
      case 'philo:page-running': return { ok: true, running: pageRunning.has(msg.url.split('#')[0]) };
      case 'philo:page-reset': return resetPage(msg.url);
      case 'philo:tts': return ttsKyma(msg);
      case 'philo:test-key': {
        // Kiểm key + model của nhà cung cấp đang chọn trong Cài đặt (chưa cần lưu), và tải danh sách model
        const s = await getSettings();
        if (msg.provider) s.provider = msg.provider;
        if (s.provider === 'gemini') { if (msg.key) s.geminiKey = msg.key; if (msg.model) s.geminiModel = msg.model; }
        else { if (msg.key) s.key = msg.key; if (msg.model) s.model = msg.model; }
        s.chat = chatCfg(s);
        let models = [];
        try {
          const lr = await fetch(`${s.chat.base}/models`, { headers: { Authorization: `Bearer ${s.chat.key}` } });
          if (lr.ok) models = C.chatModelIds(await lr.json(), s.chat.provider);
        } catch (e) { /* danh sách model không bắt buộc */ }
        const r = await kymaChat(s, [{ role: 'user', content: 'Trả lời đúng một chữ: OK' }], { max_tokens: 2000, noFallback: true });
        return { ok: true, model: r.model, cost: r.cost, models };
      }
      case 'philo:open-options': chrome.runtime.openOptionsPage(); return { ok: true };
      case 'philo:shortcuts': return { ok: true, keys: await shortcuts() };
      case 'philo:open-guide': chrome.tabs.create({ url: chrome.runtime.getURL('src/guide.html') + (msg.hash || '') }); return { ok: true };
      case 'philo:open-panel': {
        await chrome.sidePanel.open({ tabId: msg.tabId });
        return { ok: true };
      }
      default: return { ok: false, error: 'unknown' };
    }
  };
  run().then(reply, (e) => reply({ ok: false, error: e.message || String(e) }));
  return true;
});

function pick(job) { return { title: job.title, sents: job.sents, vi: job.vi, ctx: job.ctx, cost: job.cost, model: job.model }; }

chrome.tabs.onRemoved.addListener((tabId) => {
  for (const job of jobs.values()) {
    job.tabs.delete(tabId);
    if (!job.tabs.size) job.stopped = true;
  }
});
