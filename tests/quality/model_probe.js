// Thử nhiều model dịch trên một nhà cung cấp kiểu OpenAI (Kyma, Google Gemini…) bằng đúng lời dặn dịch của Philomath.
// node tests/quality/model_probe.js <file .env chứa key> <tên biến key> <base URL> <model1,model2,…> [thư mục ra]
// Ghi kết quả (không chứa key) ra probe-<thời gian>.json. Mỗi model: 1 lần gọi 10 câu (vài phần nghìn USD).
const fs = require('fs');
const path = require('path');
const C = require('../../extension/src/lib/core.js');

const [envFile, keyVar, base, modelList, outDir = '.'] = process.argv.slice(2);
const key = (fs.readFileSync(envFile, 'utf8').match(new RegExp(`^${keyVar}=(.+)$`, 'm')) || [])[1]?.trim().replace(/^"|"$/g, '');
if (!key) { console.error('Không thấy key'); process.exit(1); }

// 10 câu khó trong báo cáo QA 27/11 (video W9YfKZaK7KI)
const SRC = [
  "I think you're probably the most anticipated guest of the year for multiple reasons.",
  'Delphi is undergoing a code base migration.',
  "When I come back, No. Vercel (That's amazing.) is our infrastructure provider.",
  'from a giant to another giant, but not necessarily known for infra at the time.',
  "Every time I've developed a product, it's come from genuine interest and personal experience.",
  'So, I used you know, work at a company that deployed software to the data center.',
  'I felt like I felt stupid.',
  "And so, the cloud in many ways has been one of the humanity's greatest achievements because it gave us infinite compute capacity",
  'And now you\'ve seen how much (Mhm) that has made this future of super intelligence happen.',
  "we call it agentic infrastructure, but in the past we've toyed with the term self-driving infrastructure.",
];
const batch = SRC.map((src, i) => ({ id: i + 1, src }));
const msgs = C.translateMessages({ title: 'Vercel CEO: How 1 Person + AI Agents Could Build a $1T Company | Guillermo Rauch', ctx: null, glossary: C.DEFAULT_GLOSSARY, prev: [], batch });

(async () => {
  const results = [];
  for (const model of modelList.split(',')) {
    const t0 = Date.now();
    const r = { model };
    try {
      const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 120000);
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST', signal: ctl.signal,
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, messages: msgs, max_tokens: 12000, temperature: 0.2 }),
      });
      clearTimeout(to);
      const body = await res.text();
      r.status = res.status; r.secs = (Date.now() - t0) / 1000;
      if (!res.ok) { r.error = body.slice(0, 300); }
      else {
        const d = JSON.parse(body);
        const text = d.choices?.[0]?.message?.content || '';
        r.cost = Number(d.usage?.cost || 0); r.usage = d.usage; r.finish = d.choices?.[0]?.finish_reason;
        if (!text.trim()) r.error = 'rỗng (finish=' + r.finish + ')';
        else {
          try {
            const { map, missing } = C.mergeTranslations(batch, C.parseJsonLoose(text), { strict: true });
            r.missing = missing; r.vi = map;
          } catch (e) { r.error = 'JSON hỏng: ' + text.slice(0, 200); }
        }
      }
    } catch (e) { r.status = 0; r.secs = (Date.now() - t0) / 1000; r.error = String(e.message || e); }
    results.push(r);
    console.log(`${model.padEnd(26)} ${String(r.status).padEnd(4)} ${r.secs.toFixed(1).padStart(5)} s  ${r.error ? 'LỖI: ' + r.error.slice(0, 140) : `thiếu ${r.missing.length}/10, phí ${r.cost}`}`);
  }
  const f = path.join(outDir, `probe-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ base, src: SRC, results }, null, 1));
  console.log('Đã ghi', f, '| tổng phí', results.reduce((a, r) => a + (r.cost || 0), 0).toFixed(5), 'USD');
})();
