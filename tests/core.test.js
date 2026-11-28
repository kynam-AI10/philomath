// Chạy: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../extension/src/lib/core.js');

// Phụ đề tự động (ASR) kiểu YouTube: mẩu chữ có tOffsetMs, không dấu câu, sự kiện chồng nhau, dòng "\n"
const asr = { events: [
  { tStartMs: 0, dDurationMs: 4000, wWinId: 1, segs: [{ utf8: 'so' }, { utf8: ' when', tOffsetMs: 300 }, { utf8: ' we', tOffsetMs: 600 }, { utf8: ' came', tOffsetMs: 900 }, { utf8: ' to', tOffsetMs: 1200 }, { utf8: ' market', tOffsetMs: 1500 }] },
  { tStartMs: 1900, dDurationMs: 100, aAppend: 1, segs: [{ utf8: '\n' }] },
  { tStartMs: 2000, dDurationMs: 3000, wWinId: 1, segs: [{ utf8: 'we' }, { utf8: ' were', tOffsetMs: 250 }, { utf8: ' naive', tOffsetMs: 500 }] },
  { tStartMs: 4200, dDurationMs: 3000, wWinId: 1, segs: [{ utf8: 'mastery' }, { utf8: ' matters', tOffsetMs: 400 }] },
] };
// Phụ đề làm tay: mỗi sự kiện một dòng, có dấu câu, câu bị ngắt giữa hai dòng
const manual = { events: [
  { tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'Hello everyone, today we talk' }] },
  { tStartMs: 3000, dDurationMs: 2000, segs: [{ utf8: 'about pricing. It matters a lot!' }] },
  { tStartMs: 6000, dDurationMs: 1500, segs: [{ utf8: '[Music]' }] },
] };

test('json3ToWords: ASR có mốc từng từ, bỏ dòng xuống hàng', () => {
  const w = C.json3ToWords(asr);
  assert.equal(w[0].w, 'so');
  assert.equal(w.find((x) => x.w === 'market').t, 1.5);
  assert.ok(!w.some((x) => x.w === '\n' || x.w === ''));
  assert.equal(w.length, 11);
});

test('groupSentences: ASR cắt khi lặng > 0,7 giây', () => {
  const s = C.groupSentences(C.json3ToWords(asr));
  assert.ok(s.length >= 2, JSON.stringify(s));
  assert.equal(s[0].start, 0);
  assert.ok(s.every((x, i) => x.id === i + 1));
  assert.ok(s.every((x) => x.end >= x.start));
});

test('groupSentences: phụ đề tay gộp câu bị ngắt dòng, cắt ở dấu chấm, bỏ [Music]', () => {
  const s = C.groupSentences(C.json3ToWords(manual));
  assert.equal(s[0].src, 'Hello everyone, today we talk about pricing.');
  assert.equal(s[1].src, 'It matters a lot!');
  assert.ok(!s.some((x) => x.src.includes('[Music]')));
});

test('groupSentences: câu không dài quá 12 giây', () => {
  const words = Array.from({ length: 100 }, (_, i) => ({ t: i * 0.3, end: i * 0.3 + 0.3, w: 'word' }));
  const s = C.groupSentences(words);
  assert.ok(s.every((x) => x.end - x.start <= 12.5));
});

test('findAt: tìm câu theo thời gian, giữ thêm 1,5 giây sau câu cuối', () => {
  const s = [{ id: 1, start: 0, end: 2 }, { id: 2, start: 2, end: 4 }, { id: 3, start: 10, end: 12 }];
  assert.equal(C.findAt(s, 0.5), 0);
  assert.equal(C.findAt(s, 2), 1);
  assert.equal(C.findAt(s, 5), 1);
  assert.equal(C.findAt(s, 7), -1);
  assert.equal(C.findAt(s, 11), 2);
  assert.equal(C.findAt(s, -1), -1);
});

const sents = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, start: i * 3, end: i * 3 + 3, src: 's' + i }));

test('nextBatch: lô đầu 10 câu tại chỗ đang xem', () => {
  const b = C.nextBatch(sents, new Set(), 300);
  assert.equal(b.length, 10);
  assert.equal(b[0].id, 100);
});

test('nextBatch: đi tiếp phía sau, rồi mới quay lại phía trước', () => {
  const done = new Set(Array.from({ length: 101 }, (_, i) => 100 + i)); // 100..200 xong
  const b = C.nextBatch(sents, done, 300);
  assert.equal(b[b.length - 1].id, 99); // quay về trước vị trí đang xem
  assert.ok(b.every((x) => x.id < 100));
  const done2 = new Set(Array.from({ length: 10 }, (_, i) => 100 + i));
  const b2 = C.nextBatch(sents, done2, 300);
  assert.equal(b2[0].id, 110);
  assert.equal(b2.length, 40);
});

test('nextBatch: hết việc thì trả rỗng; bufferAhead đếm giây đã dịch phía trước', () => {
  const all = new Set(sents.map((s) => s.id));
  assert.deepEqual(C.nextBatch(sents, all, 50), []);
  const done = new Set(Array.from({ length: 40 }, (_, i) => 100 + i));
  assert.equal(C.bufferAhead(sents, done, 300), 117); // câu 100 bắt đầu 297s; câu 139 kết thúc 417s
  assert.equal(C.bufferAhead(sents, new Set(), 300), 0);
});

test('parseGlossary / glossaryForPrompt', () => {
  const g = C.parseGlossary('MRR\n# ghi chú\nchurn = tỷ lệ rời bỏ\n\n agent ');
  assert.deepEqual(g, [{ src: 'MRR', vi: '' }, { src: 'churn', vi: 'tỷ lệ rời bỏ' }, { src: 'agent', vi: '' }]);
  const p = C.glossaryForPrompt(g);
  assert.match(p, /Giữ nguyên tiếng Anh, không dịch: MRR, agent/);
  assert.match(p, /churn → tỷ lệ rời bỏ/);
  assert.equal(C.glossaryToText(g), 'MRR\nchurn = tỷ lệ rời bỏ\nagent');
});

test('parseJsonLoose: chịu được ```json và chữ thừa', () => {
  assert.deepEqual(C.parseJsonLoose('```json\n[{"id":1,"vi":"a"}]\n```'), [{ id: 1, vi: 'a' }]);
  assert.deepEqual(C.parseJsonLoose('Đây là kết quả: [{"id":2,"vi":"b"}] xong'), [{ id: 2, vi: 'b' }]);
  assert.deepEqual(C.parseJsonLoose('{"chu_de":"x"}'), { chu_de: 'x' });
  assert.throws(() => C.parseJsonLoose('không có json'));
});

test('mergeTranslations: bỏ id lạ, báo id thiếu', () => {
  const r = C.mergeTranslations([{ id: 1 }, { id: 2 }, { id: 3 }], [{ id: '1', vi: 'một' }, { id: 9, vi: 'lạ' }, { id: 3, vi: '  ' }]);
  assert.deepEqual(r.map, { 1: 'một' });
  assert.deepEqual(r.missing, [2, 3]);
});

test('fmtTime / parseTime / extractTimestamps', () => {
  assert.equal(C.fmtTime(65), '1:05');
  assert.equal(C.fmtTime(3725), '1:02:05');
  assert.equal(C.parseTime('1:02:05'), 3725);
  assert.deepEqual(C.extractTimestamps('Ý A [1:05], ý B [1:02:05]').map((x) => x.sec), [65, 3725]);
});

test('speechRate: giới hạn 0,9–1,6 nhân tốc độ phát', () => {
  assert.equal(C.speechRate('một hai', 10), 0.9);
  assert.equal(C.speechRate('a '.repeat(100), 2), 1.6);
  assert.equal(C.speechRate('a '.repeat(100), 2, 1.25), 2);
});

test('estimateUsd theo số đo 27/11', () => {
  assert.ok(Math.abs(C.estimateUsd(903, 'gemini-3.5-flash-lite') - 0.0115) < 1e-9);
  assert.ok(Math.abs(C.estimateUsd(903, 'gemini-3.7-flash') - 0.0478) < 1e-9);
  assert.equal(C.estimateUsd(100, 'model-la'), null);
});

test('translateMessages có ngữ cảnh, thuật ngữ, id', () => {
  const m = C.translateMessages({ title: 'T', ctx: { chu_de: 'AI' }, glossary: [{ src: 'MRR', vi: '' }], prev: [], batch: [{ id: 5, src: 'Hi' }] });
  assert.match(m[0].content, /MRR/);
  assert.match(m[0].content, /"chu_de":"AI"/);
  assert.deepEqual(JSON.parse(m[1].content), [{ id: 5, src: 'Hi' }]);
});

// ---- Theo báo cáo kiểm thử 27/11 ----
const W = (arr, step = 0.35) => arr.map((w, i) => ({ t: i * step, end: i * step + step, w }));

test('">>" (đổi người nói) luôn ngắt câu và không còn trong chữ', () => {
  const s = C.groupSentences(W('is our provider >> That\'s amazing. >> And now you see'.split(' ')));
  assert.ok(s.every((x) => !x.src.includes('>>')), JSON.stringify(s));
  assert.ok(s.some((x) => x.src.startsWith("That's amazing")));
});

test('không để mẩu đuôi 1–2 từ: "personal / experience." nằm chung câu', () => {
  const words = W('it comes from a place of genuine interest and deep personal experience.'.split(' '));
  const s = C.groupSentences(words, { softWords: 9 });
  assert.equal(s.length, 1, JSON.stringify(s));
});

test('mẩu < 1 giây, ≤ 3 từ được gộp vào câu bên cạnh; mỗi câu hiện ≥ 1 giây khi còn chỗ', () => {
  // "right?" chỉ có 0,3 giây trước câu sau → gộp; câu ngắn còn chỗ thì giữ riêng và kéo dài tới 1 giây
  const words = [...W('so that is the main point of the talk today.'.split(' ')), { t: 4.5, end: 4.7, w: 'right?' }, ...W('next we look at pricing models for startups.'.split(' ')).map((x) => ({ ...x, t: x.t + 4.8, end: x.end + 4.8 }))];
  const s = C.groupSentences(words);
  assert.ok(!s.some((x) => x.src === 'right?'), JSON.stringify(s.map((x) => x.src)));
  assert.ok(s.slice(0, -1).every((x) => x.end - x.start >= 1.0));
});

test('phụ đề có dấu câu: câu 20 từ không bị chặt giữa chừng', () => {
  const txt = 'The cloud has been one of the greatest achievements of humanity in my view and it keeps growing every year. Next sentence here.';
  const s = C.groupSentences(W(txt.split(' '), 0.3));
  assert.ok(s[0].src.endsWith('every year.'), JSON.stringify(s.map((x) => x.src)));
});

test('bảng thuật ngữ mặc định không còn từ thông dụng', () => {
  const keep = C.DEFAULT_GLOSSARY.map((g) => g.src);
  for (const w of ['product', 'founder', 'deploy', 'cloud', 'niche']) assert.ok(!keep.includes(w), w);
  assert.ok(keep.includes('MRR') && keep.includes('agent'));
  assert.match(C.translateMessages({ batch: [{ id: 1, src: 'x' }], glossary: C.DEFAULT_GLOSSARY })[0].content, /dịch sang tiếng Việt dễ hiểu/);
});

// ---- Theo báo cáo kiểm lại 27/11 chiều ----
test('câu ngắn sát câu sau: lùi đầu câu sau để câu ngắn hiện đủ 1 giây', () => {
  // Lời xen của người khác (">>") giữa câu, như 1:09 "Thật tuyệt vời." trong video thật
  const words = [{ t: 0, end: 0.3, w: ">> That's" }, { t: 0.3, end: 0.6, w: 'amazing.' },
    ...W('>> is our infrastructure provider for the whole company today.'.split(' ')).map((x) => ({ ...x, t: x.t + 0.75, end: x.end + 0.75 }))];
  const s = C.groupSentences(words);
  assert.equal(s[0].src, "That's amazing.");
  assert.ok(s[0].end - s[0].start >= 1.0, JSON.stringify(s));
  assert.ok(s[1].start >= 1.0 && s[1].end - s[1].start >= 1.0);
});

test('mergeTranslations: bản dịch lẫn chữ Trung → coi là thiếu (rejectCJK) hoặc làm sạch', () => {
  const b = [{ id: 1 }, { id: 2 }];
  const arr = [{ id: 1, vi: 'bởi các nhà设计 web' }, { id: 2, vi: 'bình thường' }];
  const r1 = C.mergeTranslations(b, arr, { rejectCJK: true });
  assert.deepEqual(r1.missing, [1]);
  const r2 = C.mergeTranslations(b, arr);
  assert.equal(r2.map[1], 'bởi các nhà web');
  assert.match(C.pageMessages({ blocks: [{ id: 1, src: 'x' }] })[0].content, /không chèn chữ Trung/);
  assert.match(C.translateMessages({ batch: [{ id: 1, src: 'x' }] })[0].content, /mmm/);
});

test('mergeTranslations: bản dịch mất dấu → coi là thiếu (strict); bỏ từ đệm Mmm', () => {
  const b = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }];
  const arr = [
    { id: 1, vi: 'Ban chat cua su tham vong lam tram trong them van de nay' },
    { id: 2, vi: 'Thực tế, ngày nay... Mmm.' },
    { id: 3, vi: 'Mmm.' },
    { id: 4, vi: 'OK Vercel' },
  ];
  const r1 = C.mergeTranslations(b, arr, { strict: true });
  assert.deepEqual(r1.missing, [1]);
  assert.equal(r1.map[2], 'Thực tế, ngày nay...');
  assert.equal(r1.map[3], 'Mmm.'); // cả câu chỉ là từ đệm thì giữ, không để trống
  assert.equal(r1.map[4], 'OK Vercel'); // câu ngắn tên riêng không bị coi là mất dấu
  const r2 = C.mergeTranslations(b, arr);
  assert.deepEqual(r2.missing, [1]); // bản mất dấu không bao giờ được nhận, kể cả lần thử cuối
  assert.equal(C.goodVi(arr[0].vi), false);
  assert.equal(C.goodVi('bởi các nhà设计 web'), false);
  assert.equal(C.goodVi('Tôi nghĩ anh là vị khách được mong đợi nhất'), true);
  assert.equal(C.cleanVi('…điều đó tạo ra... Mmm.'), '…điều đó tạo ra...');
  assert.match(C.pageMessages({ blocks: [{ id: 1, src: 'x' }] })[0].content, /có dấu đầy đủ/);
});

test('fixTimings: bản lưu cũ có câu xen ngắn 0,75 giây được chỉnh lên ≥ 1 giây', () => {
  const s = C.fixTimings([
    { id: 1, start: 67.0, end: 68.2, src: 'When I come back, No. Vercel' },
    { id: 2, start: 68.25, end: 69.0, src: "That's amazing." },
    { id: 3, start: 69.0, end: 71.5, src: 'is our infrastructure provider.' },
  ]);
  assert.ok(s[1].end - s[1].start >= 0.99, JSON.stringify(s));
  assert.ok(s[2].end - s[2].start >= 1.0);
  assert.ok(s[0].end <= s[1].start && s[1].end <= s[2].start);
});

test('lời xen ngắn của người khác giữa câu đang nói dở: nối thành một dòng, lời xen trong ngoặc (1:07–1:10)', () => {
  const s = C.groupSentences(W(">> When I come back, Vercel >> That's amazing. >> is our infrastructure provider. >> And now you see it".split(' ')));
  const line = s.find((x) => x.src.includes('Vercel'));
  assert.equal(line.src, "When I come back, Vercel (That's amazing.) is our infrastructure provider.", JSON.stringify(s));
  assert.ok(!s.some((x) => x.src === "That's amazing."));
  // Câu trước đã xong (có dấu chấm) hoặc câu sau viết hoa thì không nối
  const s2 = C.groupSentences(W(">> We use Vercel today. >> That's amazing. >> is our provider".split(' ')));
  assert.ok(s2.some((x) => x.src === "That's amazing."), JSON.stringify(s2));
});

test('toSrt: phụ đề song ngữ, mốc giờ đúng định dạng SRT, câu chưa dịch chỉ có tiếng Anh', () => {
  const srt = C.toSrt([{ id: 1, start: 0.5, end: 2.25, src: 'Hello there.' }, { id: 2, start: 3661.007, end: 3662, src: 'Not yet.' }], { 1: 'Xin chào.' });
  assert.equal(srt, '1\n00:00:00,500 --> 00:00:02,250\nXin chào.\nHello there.\n\n2\n01:01:01,007 --> 01:01:02,000\nNot yet.\n');
});

test('chatModelIds: chỉ giữ model chữ; Google bỏ tiền tố models/; hasChatKey theo nhà cung cấp', () => {
  const kyma = { data: [{ id: 'gemini-3.5-flash-lite', type: 'language' }, { id: 'qwen3-embedding-8b', type: 'embedding' }, { id: 'gpt-transcribe', type: 'transcription' }, { id: 'deepseek-v4-flash', type: 'language' }] };
  assert.deepEqual(C.chatModelIds(kyma, 'kyma'), ['deepseek-v4-flash', 'gemini-3.5-flash-lite']);
  const g = { data: [{ id: 'models/gemini-flash-latest' }, { id: 'models/text-embedding-004' }, { id: 'models/gemini-2.9-flash-tts' }, { id: 'models/imagen-4' }, { id: 'models/gemini-2.9-pro' }] };
  assert.deepEqual(C.chatModelIds(g, 'gemini'), ['gemini-2.9-pro', 'gemini-flash-latest']);
  assert.equal(C.hasChatKey({ provider: 'gemini', key: 'k' }), false);
  assert.equal(C.hasChatKey({ provider: 'gemini', geminiKey: 'g' }), true);
  assert.equal(C.hasChatKey({ key: 'k' }), true);
  assert.ok(C.modelsFor('kyma').some((m) => m.id === C.DEFAULT_MODEL));
  assert.ok(C.modelsFor('gemini').some((m) => m.id === C.PROVIDERS.gemini.defaultModel));
});

test('bỏ từ đệm trong ngoặc: "(Mhm)" giữa câu', () => {
  assert.equal(C.cleanVi('Và giờ anh đã thấy điều đó (Mhm) góp phần tạo nên tương lai.'), 'Và giờ anh đã thấy điều đó góp phần tạo nên tương lai.');
  assert.equal(C.cleanVi('Vercel (Thật tuyệt vời.) là nhà cung cấp'), 'Vercel (Thật tuyệt vời.) là nhà cung cấp');
});

test('mất dấu ở đoạn dài: vài chữ có dấu lẻ vẫn bị bắt; đoạn nhiều tên riêng tiếng Anh không bị bắt nhầm', () => {
  const lossy = 'Cach de co y tuong startup khong phai la co gang suy nghi ve cac y tuong startup. Do la mot cong thức te hai, ban se nghi ra nhung y tuong nghe hop ly nhung that ra khong ai can.';
  assert.equal(C.goodVi(lossy), false);
  assert.equal(C.goodVi('Vercel, Next.js, AWS, Google Cloud và Microsoft Azure là các nền tảng mà nhiều startup dùng.'), true);
  assert.equal(C.goodVi('Paul Graham, Y Combinator, Viaweb, Hacker News'), true);
  const chunks = C.pageChunks([{ id: 1, src: 'a'.repeat(3000) }, { id: 2, src: 'b'.repeat(1500) }, { id: 3, src: 'c'.repeat(100) }]);
  assert.deepEqual(chunks.map((c) => c.map((b) => b.id)), [[1], [2, 3]]);
  assert.equal(C.pageChunks(Array.from({ length: 45 }, (_, i) => ({ id: i, src: 'x' }))).length, 3);
});

test('lời đệm của người kia lẫn trong phụ đề tự động bị bỏ trước khi dịch; lời đáp mở đầu câu mới vẫn giữ', () => {
  const mk = (t) => t.split(' ').map((w, i) => ({ w, t: i * 0.3, end: i * 0.3 + 0.25 }));
  const out = (t) => C.dropBackchannel(mk(t)).map((x) => x.w).join(' ');
  assert.equal(out('I want Right. people to write'), 'I want people to write');
  assert.equal(out('how much Mhm. that has made'), 'how much that has made');
  assert.equal(out('Tradeoffs, too. Um Sometimes'), 'Tradeoffs, too. Sometimes');
  assert.equal(out('go after. Right. Every day'), 'go after. Right. Every day');
  assert.equal(out('Right? Because'), 'Right? Because');
  assert.equal(out('She turned right. then'), 'She turned right. then');
  assert.equal(C.cleanVi('Và giờ bạn đã thấy điều đó (Ừm.)'), 'Và giờ bạn đã thấy điều đó');
  assert.equal(C.cleanVi('(Đúng vậy.) Mỗi ngày bạn'), 'Mỗi ngày bạn');
  assert.equal(C.cleanVi('Thật thú vị. (Host: Đúng.)'), 'Thật thú vị.');
  assert.equal(C.cleanVi('Vercel (Tuyệt thật.) mới là'), 'Vercel (Tuyệt thật.) mới là');
  assert.match(C.translateMessages({ batch: [{ id: 1, src: 'x' }] })[0].content, /Không dùng "em"/);
});

test('mất dấu: đoạn viết hoa toàn bộ và chữ dạng tách dấu (NFD); bài viết giữ lời trong ngoặc có nghĩa', () => {
  assert.equal(C.goodVi('CACH DE CO Y TUONG STARTUP KHONG PHAI LA CO GANG SUY NGHI VE CAC Y TUONG'), false);
  assert.equal(C.goodVi('Cách để có ý tưởng khởi nghiệp không phải là cố gắng nghĩ ra ý tưởng'.normalize('NFD')), true);
  const r = C.mergeTranslations([{ id: 1 }], [{ id: 1, vi: 'Câu trả lời là (đúng vậy) không có cách nào khác.' }]);
  assert.equal(r.map[1], 'Câu trả lời là (đúng vậy) không có cách nào khác.');
  const v = C.mergeTranslations([{ id: 1 }], [{ id: 1, vi: 'Thật thú vị. (Đúng vậy.)' }], { video: true });
  assert.equal(v.map[1], 'Thật thú vị.');
});

test('0.2.4: model mặc định 3.7 Flash, lite là lựa chọn tiết kiệm; lọc model không dùng để dịch', () => {
  assert.equal(C.DEFAULT_MODEL, 'gemini-3.7-flash');
  assert.equal(C.BACKUP_MODEL, 'gemini-3.5-flash-lite');
  assert.match(C.MODELS.find((m) => m.id === 'gemini-3.5-flash-lite').label, /tiết kiệm/);
  const g = { data: [{ id: 'models/gemini-2.5-computer-use-preview-10-2025' }, { id: 'models/gemini-3.1-pro-preview-customtools' }, { id: 'models/gemini-flash-latest' }] };
  assert.deepEqual(C.chatModelIds(g, 'gemini'), ['gemini-flash-latest']);
});

test('0.2.4: prompt phụ đề dặn bỏ câu nói dở, cụm đệm, "you" chung dịch là "bạn"', () => {
  const sys = C.translateMessages({ title: 't', batch: [{ id: 1, src: 'x' }] })[0].content;
  assert.match(sys, /câu bỏ dở/);
  assert.match(sys, /bạn biết đấy/);
  assert.match(sys, /không trộn "anh" với "bạn"/);
});

test('0.2.4: splitCue chia câu dài làm 2–3 phần tại dấu câu, không ngắt trong ngoặc, đủ thời gian mới chia', () => {
  const vi = 'Vì vậy, nếu bạn là sinh viên khoa học máy tính và muốn khởi nghiệp, tốt hơn hết bạn nên học một lớp về di truyền học. Hoặc tuyệt hơn nữa, hãy đi làm cho một công ty công nghệ sinh học.';
  const src = 'So if you are a CS major and you want to start a startup, you are better off taking a class on genetics. Or better yet, go work for a biotech company.';
  const parts = C.splitCue(vi, src, { dur: 8 });
  assert.equal(parts.length, 2);
  assert.match(parts[0].vi, /di truyền học\.$/); // ngắt sau dấu chấm
  assert.equal(parts.map((p) => p.vi).join(' '), vi); // không mất chữ
  assert.equal(parts[0].from, 0); assert.equal(parts[1].to, 1);
  assert.ok(parts[0].to > 0.3 && parts[0].to < 0.7);
  assert.equal(parts.map((p) => p.src).join(' '), src);
  // Câu ngắn hoặc thời lượng quá ngắn: giữ nguyên
  assert.equal(C.splitCue('Xin chào các bạn.', 'Hello.', { dur: 5 }).length, 1);
  assert.equal(C.splitCue(vi, src, { dur: 2 }).length, 1);
  // Không ngắt trong ngoặc
  const pv = 'Khi tôi quay lại thì không, Vercel (một nhà cung cấp hạ tầng rất lớn, rất tuyệt, ai cũng biết, đúng không) mới là nhà cung cấp hạ tầng của chúng tôi lúc ấy.';
  for (const p of C.splitCue(pv, 'x y', { dur: 8 })) assert.equal((p.vi.match(/\(/g) || []).length, (p.vi.match(/\)/g) || []).length);
});

test('0.2.4: toSrt chia câu dài thành nhiều khối liền mạch', () => {
  const vi = 'Vì vậy, nếu bạn là sinh viên khoa học máy tính và muốn khởi nghiệp, tốt hơn hết bạn nên học một lớp về di truyền học. Hoặc tuyệt hơn nữa, hãy đi làm cho một công ty công nghệ sinh học.';
  const srt = C.toSrt([{ id: 1, start: 10, end: 18, src: 'So if you are a CS major. Or better yet, go work for a biotech company.' }], { 1: vi });
  const blocks = srt.trim().split('\n\n');
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /^1\n00:00:10,000 --> 00:00:1\d,\d{3}\n/);
  assert.match(blocks[1], /^2\n00:00:1\d,\d{3} --> 00:00:18,000\n/);
  assert.equal(blocks[0].split('\n')[1].split(' --> ')[1], blocks[1].split('\n')[1].split(' --> ')[0]);
});

test('0.2.4 (soát): splitCue không tạo phần dưới 1,2 giây, dur lạ thì giữ nguyên, câu Anh không chia khớp thì giữ nguyên', () => {
  const lop = 'a'.repeat(80) + '. ' + 'b'.repeat(40);
  assert.equal(C.splitCue(lop, 'x y z w', { dur: 2.4 }).length, 1);
  for (const dur of [NaN, 0, -3]) assert.equal(C.splitCue(lop + ' ' + lop, 'a b. c d', { dur }).length, 1);
  const vi = 'Câu thứ nhất khá dài để kiểm tra việc chia phụ đề cho dễ đọc trên màn hình nhỏ của người xem, nhất là khi người nói nói nhanh. Câu thứ hai cũng dài tương tự, có thêm vài chữ nữa cho đủ.';
  const one = C.splitCue(vi, 'Yes.', { dur: 8 });
  assert.equal(one.length, 1);
  assert.equal(one[0].src, 'Yes.');
  for (const dur of [3, 4, 6, 8, 12]) {
    const ps = C.splitCue(vi, 'First long sentence here, quite long indeed. Second one is also long, with a few more words.', { dur });
    for (const p of ps) assert.ok((p.to - p.from) * dur >= 1.2 - 1e-9, `dur ${dur}`);
  }
});

test('0.2.4 (soát): prompt giữ phủ định, mức độ, tự sửa; không lược mẩu bị cắt giữa câu', () => {
  const sys = C.translateMessages({ title: 't', batch: [{ id: 1, src: 'x' }] })[0].content;
  assert.match(sys, /giữ phủ định/);
  assert.match(sys, /Không trả bản dịch rỗng/);
});

test('0.2.7: phụ đề bị model trả lệch câu (quá ngắn / quá dài so với câu gốc) thì dịch lại, lần cuối vẫn nhận', () => {
  const batch = [
    { id: 1, src: 'I think going back to the inputs and outputs metaphor, you come because you have watched the' },
    { id: 2, src: 'Thanks for tuning in.' },
    { id: 3, src: 'We shipped the new product last week.' },
  ];
  const arr = [
    { id: 1, vi: 'đầu ra.' },
    { id: 2, vi: 'Nếu bạn thích tập ngày hôm nay và muốn nhận lời khuyên mỗi tuần thì hãy đăng ký kênh và bật chuông thông báo nhé.' },
    { id: 3, vi: 'Chúng tôi đã ra mắt sản phẩm mới tuần trước.' },
  ];
  const strict = C.mergeTranslations(batch, arr, { strict: true, video: true });
  assert.deepEqual(strict.missing, [1, 2]);
  assert.ok(strict.map[3]);
  const last = C.mergeTranslations(batch, arr, { strict: false, video: true });
  assert.deepEqual(last.missing, []);
  // Bài viết (không có câu gốc trong lô) và câu ngắn dịch dài vừa phải: không bị coi là lệch
  assert.equal(C.lengthMismatch('Yes.', 'Vâng, đúng vậy.'), false);
  assert.equal(C.lengthMismatch('It is kind of expensive, honestly, for most people.', 'Thành thật mà nói, với hầu hết mọi người thì nó hơi đắt.'), false);
});
