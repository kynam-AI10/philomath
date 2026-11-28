const C = globalThis.PhiloCore;
const $ = (id) => document.getElementById(id);
const DEF = { provider: 'kyma', key: '', model: C.DEFAULT_MODEL, geminiKey: '', geminiModel: C.PROVIDERS.gemini.defaultModel,
  display: 'bilingual', fontSize: 26, singleKeys: true, dub: false, dubSource: 'auto', duck: 0.15 };

$('kymaSignup').href = C.KYMA_SIGNUP_URL;
$('geminiSignup').href = C.PROVIDERS.gemini.signupUrl;

let cur = { ...DEF };          // cài đặt đang sửa (chưa lưu)
const extra = { kyma: [], gemini: [] }; // model tải về từ nhà cung cấp sau "Kiểm key"
const provider = () => document.querySelector('input[name=provider]:checked')?.value || 'kyma';
const modelOf = (p) => (p === 'gemini' ? cur.geminiModel : cur.model);

/** Đổ danh sách model của nhà cung cấp p vào ô chọn: model gợi ý trước, rồi toàn bộ model tải về. */
function fillModels(p, selected) {
  const sel = $('model');
  sel.innerHTML = '';
  const rec = C.modelsFor(p);
  const g1 = document.createElement('optgroup'); g1.label = 'Gợi ý cho dịch phụ đề';
  for (const m of rec) { const o = document.createElement('option'); o.value = m.id; o.textContent = m.label; g1.appendChild(o); }
  sel.appendChild(g1);
  const more = extra[p].filter((id) => !rec.some((m) => m.id === id));
  if (more.length) {
    const g2 = document.createElement('optgroup'); g2.label = `Các model khác của ${C.PROVIDERS[p].name} (${more.length})`;
    for (const id of more) { const o = document.createElement('option'); o.value = id; o.textContent = id; g2.appendChild(o); }
    sel.appendChild(g2);
  }
  const all = [...rec.map((m) => m.id), ...more];
  if (all.includes(selected)) { sel.value = selected; $('customModel').value = ''; }
  else { sel.value = C.PROVIDERS[p].defaultModel; $('customModel').value = selected && selected !== C.PROVIDERS[p].defaultModel ? selected : ''; }
  $('modelNote').textContent = p === 'gemini'
    ? 'Model của Google, dùng key Gemini của bạn. Philomath không tính được phí cho Gemini.'
    : 'Model mặc định dịch tự nhiên nhất; model tiết kiệm rẻ hơn khoảng 4 lần. Model chọn bị lỗi thì Philomath tự dùng model dự phòng (Gemini 3.5 Flash Lite; nếu đang dùng chính model đó thì Gemini 3.7 Flash) để vẫn dịch được, và báo ở đây.';
}

function showProvider(p) {
  $('pv-kyma').hidden = p !== 'kyma';
  $('pv-gemini').hidden = p !== 'gemini';
  fillModels(p, modelOf(p));
}

/** Ghi model đang chọn trên màn hình vào cur (để đổi qua lại nhà cung cấp không mất lựa chọn). */
function keepModel(p) {
  const m = $('customModel').value.trim() || $('model').value;
  if (p === 'gemini') cur.geminiModel = m; else cur.model = m;
}

// Chọn một model trong danh sách thì bỏ tên model gõ tay cũ (ô gõ tay được ưu tiên khi lưu)
$('model').addEventListener('change', () => { $('customModel').value = ''; });
let shown = 'kyma';
document.querySelectorAll('input[name=provider]').forEach((r) => r.addEventListener('change', () => {
  keepModel(shown);
  shown = provider();
  showProvider(shown);
  $('keyStatus').textContent = '';
}));

async function load() {
  const { settings, glossary, modelFallback, modelLists } = await chrome.storage.local.get(['settings', 'glossary', 'modelFallback', 'modelLists']);
  cur = { ...DEF, ...(settings || {}) };
  Object.assign(extra, modelLists || {});
  $('key').value = cur.key;
  $('geminiKey').value = cur.geminiKey || '';
  shown = cur.provider === 'gemini' ? 'gemini' : 'kyma';
  document.querySelector(`input[name=provider][value=${shown}]`).checked = true;
  showProvider(shown);
  $('glossary').value = C.glossaryToText(glossary || C.DEFAULT_GLOSSARY);
  $('display').value = cur.display;
  $('fontSize').value = cur.fontSize;
  $('singleKeys').checked = cur.singleKeys !== false;
  $('dub').checked = !!cur.dub;
  $('dubSource').value = cur.dubSource === 'kyma' ? 'kyma' : 'auto';
  $('duck').value = Math.round((cur.duck ?? 0.15) * 100);
  savedVoice = cur.browserVoice || '';
  voices();
  // Model đã chọn từng lỗi và Philomath phải dùng model dự phòng (trong 3 ngày gần đây)
  if (modelFallback && Date.now() - modelFallback.at < 3 * 86400e3 && modelFallback.wanted === modelOf(shown)) {
    $('modelNote').textContent = `Lần dịch gần nhất, model ${modelFallback.wanted} bị lỗi nên Philomath đã dùng ${modelFallback.used}. Lỗi: ${modelFallback.error}`;
    $('modelNote').className = 'status err';
  }
}

let savedVoice = '';
function voices() {
  const vs = speechSynthesis.getVoices().filter((v) => (v.lang || '').toLowerCase().startsWith('vi'));
  const sel = $('browserVoice');
  sel.length = 1;
  for (const v of vs) { const o = document.createElement('option'); o.value = v.name; o.textContent = v.name; sel.appendChild(o); }
  sel.value = vs.some((v) => v.name === savedVoice) ? savedVoice : '';
  sel.disabled = !vs.length;
  $('voiceInfo').textContent = vs.length
    ? `Trình duyệt này có giọng tiếng Việt: ${vs.map((v) => v.name).join(', ')}. Lồng tiếng miễn phí.`
    : 'Trình duyệt này chưa có giọng tiếng Việt. Muốn lồng tiếng miễn phí, mở video bằng Microsoft Edge (có giọng HoaiMy, NamMinh). Hoặc chọn giọng Kyma (tốn phí).';
}
speechSynthesis.onvoiceschanged = voices;
voices();

async function save() {
  const { settings } = await chrome.storage.local.get('settings');
  keepModel(shown);
  const s = {
    ...DEF, ...(settings || {}),
    provider: provider(),
    key: $('key').value.trim(),
    geminiKey: $('geminiKey').value.trim(),
    model: cur.model || C.DEFAULT_MODEL,
    geminiModel: cur.geminiModel || C.PROVIDERS.gemini.defaultModel,
    display: $('display').value,
    fontSize: Math.max(14, Math.min(60, Number($('fontSize').value) || 26)),
    singleKeys: $('singleKeys').checked,
    dub: $('dub').checked,
    dubSource: $('dubSource').value,
    browserVoice: $('browserVoice').disabled ? (settings?.browserVoice || '') : $('browserVoice').value,
    duck: Math.max(0, Math.min(1, (Number($('duck').value) || 0) / 100)),
  };
  const glossary = C.parseGlossary($('glossary').value);
  await chrome.storage.local.set({ settings: s, glossary });
  // Tên model gõ tay không có trong danh sách của nhà cung cấp: báo ngay, không đợi tới lúc dịch
  const p = s.provider, m = p === 'gemini' ? s.geminiModel : s.model;
  const known = [...C.modelsFor(p).map((x) => x.id), ...extra[p]];
  if (!known.includes(m)) {
    $('modelNote').textContent = extra[p].length
      ? `Không thấy model "${m}" trong danh sách của ${C.PROVIDERS[p].name}. Nếu gõ sai tên, Philomath sẽ dùng model dự phòng ${p === 'gemini' ? C.PROVIDERS.gemini.defaultModel : C.BACKUP_MODEL}.`
      : `Chưa kiểm được tên model "${m}". Bấm "Kiểm key và tải danh sách model" để xem tên có đúng không.`;
    $('modelNote').className = 'status err';
  }
  cur = { ...s };
  $('saveStatus').textContent = 'Đã lưu.';
  $('saveStatus').className = 'status ok';
  setTimeout(() => { $('saveStatus').textContent = ''; }, 2500);
}

$('save').addEventListener('click', save);
$('test').addEventListener('click', async () => {
  const p = provider();
  const key = (p === 'gemini' ? $('geminiKey') : $('key')).value.trim();
  if (!key) { $('keyStatus').textContent = 'Chưa dán key.'; $('keyStatus').className = 'status err'; return; }
  keepModel(p);
  $('test').disabled = true;
  $('keyStatus').textContent = 'Đang kiểm…'; $('keyStatus').className = 'status';
  const r = await chrome.runtime.sendMessage({ type: 'philo:test-key', provider: p, key, model: modelOf(p) });
  $('test').disabled = false;
  if (r?.models?.length) {
    extra[p] = r.models;
    const { modelLists } = await chrome.storage.local.get('modelLists');
    await chrome.storage.local.set({ modelLists: { ...(modelLists || {}), [p]: r.models } });
    fillModels(p, modelOf(p));
  }
  if (r?.ok) {
    $('keyStatus').textContent = `Key dùng được, model ${r.model} trả lời bình thường.${r.models?.length ? ` Đã tải ${r.models.length} model dịch của ${C.PROVIDERS[p].name} (gồm cả model gợi ý) vào ô "Model dịch".` : ''} Nhớ bấm Lưu cài đặt.`;
    $('keyStatus').className = 'status ok';
  } else {
    $('keyStatus').textContent = r?.error || 'Không kiểm được key.';
    $('keyStatus').className = 'status err';
  }
});

load();

// Mục Phím tắt: phím đang đặt cho từng lệnh (đọc lại mỗi khi quay về tab này, vì người dùng có thể vừa đổi phím)
const KEY_LABEL = { translate: 'YouTube: bật/tắt phụ đề Việt. Bài viết: dịch trang, bấm lại để ẩn/hiện bản dịch', mode: 'Song ngữ / chỉ tiếng Việt', panel: 'Mở khung học',
  selection: 'Dịch đoạn chữ đang bôi đen (mọi trang)', repeat: 'YouTube: nghe lại câu đang nói', options: 'Mở trang Cài đặt này', listen: 'Nghe và dịch tab này (cần key Kyma, tốn phí)' };
async function showKeys() {
  const cmds = (await chrome.commands?.getAll?.().catch(() => [])) || [];
  const tb = $('keytable');
  tb.replaceChildren();
  for (const name of Object.keys(KEY_LABEL)) {
    const c = cmds.find((x) => x.name === name);
    if (!c) continue;
    const tr = document.createElement('tr');
    const k = document.createElement('td');
    if (c.shortcut) { const kb = document.createElement('kbd'); kb.textContent = c.shortcut; k.append(kb); } else { k.textContent = 'chưa đặt'; k.className = 'none'; }
    const d = document.createElement('td'); d.textContent = KEY_LABEL[name];
    tr.append(k, d); tb.append(tr);
  }
}
showKeys();
window.addEventListener('focus', showKeys);
$('chkeys').addEventListener('click', (e) => { e.preventDefault(); chrome.tabs.create({ url: /Edg\//.test(navigator.userAgent) ? 'edge://extensions/shortcuts' : 'chrome://extensions/shortcuts' }); });
$('guide').addEventListener('click', (e) => { e.preventDefault(); chrome.tabs.create({ url: chrome.runtime.getURL('src/guide.html') }); });
