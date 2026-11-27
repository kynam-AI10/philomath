const C = globalThis.PhiloCore;
const $ = (id) => document.getElementById(id);
const DEF = { key: '', model: C.DEFAULT_MODEL, display: 'bilingual', fontSize: 26, dub: false, dubSource: 'auto', duck: 0.15 };

for (const m of C.MODELS) {
  const o = document.createElement('option');
  o.value = m.id; o.textContent = `${m.id} · ${m.label}`;
  $('model').appendChild(o);
}

async function load() {
  const { settings, glossary } = await chrome.storage.local.get(['settings', 'glossary']);
  const s = { ...DEF, ...(settings || {}) };
  $('key').value = s.key;
  if (C.MODELS.some((m) => m.id === s.model)) { $('model').value = s.model; $('customModel').value = ''; }
  else { $('model').value = C.DEFAULT_MODEL; $('customModel').value = s.model; }
  $('glossary').value = C.glossaryToText(glossary || C.DEFAULT_GLOSSARY);
  $('display').value = s.display;
  $('fontSize').value = s.fontSize;
  $('dub').checked = !!s.dub;
  $('dubSource').value = s.dubSource === 'kyma' ? 'kyma' : 'auto';
  $('duck').value = Math.round((s.duck ?? 0.15) * 100);
  savedVoice = s.browserVoice || '';
  voices();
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
  const s = {
    ...DEF, ...(settings || {}),
    key: $('key').value.trim(),
    model: $('customModel').value.trim() || $('model').value,
    display: $('display').value,
    fontSize: Math.max(14, Math.min(60, Number($('fontSize').value) || 26)),
    dub: $('dub').checked,
    dubSource: $('dubSource').value,
    browserVoice: $('browserVoice').disabled ? (settings?.browserVoice || '') : $('browserVoice').value,
    duck: Math.max(0, Math.min(1, (Number($('duck').value) || 0) / 100)),
  };
  const glossary = C.parseGlossary($('glossary').value);
  await chrome.storage.local.set({ settings: s, glossary });
  $('saveStatus').textContent = 'Đã lưu.';
  $('saveStatus').className = 'status ok';
  setTimeout(() => { $('saveStatus').textContent = ''; }, 2500);
}

$('save').addEventListener('click', save);
$('test').addEventListener('click', async () => {
  const key = $('key').value.trim();
  if (!key) { $('keyStatus').textContent = 'Chưa dán key.'; $('keyStatus').className = 'status err'; return; }
  $('test').disabled = true;
  $('keyStatus').textContent = 'Đang kiểm…'; $('keyStatus').className = 'status';
  const r = await chrome.runtime.sendMessage({ type: 'philo:test-key', key });
  $('test').disabled = false;
  if (r?.ok) {
    $('keyStatus').textContent = `Key dùng được (model ${r.model}). Nhớ bấm Lưu cài đặt.`;
    $('keyStatus').className = 'status ok';
  } else {
    $('keyStatus').textContent = r?.error || 'Không kiểm được key.';
    $('keyStatus').className = 'status err';
  }
});

load();
