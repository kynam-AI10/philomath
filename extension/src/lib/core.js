/* Philomath core: logic dùng chung cho content script, service worker và bộ kiểm Node.
   Không phụ thuộc DOM hay chrome.*. Gắn vào globalThis.PhiloCore; trong Node thì module.exports. */
(function (root) {
  'use strict';

  const DEFAULT_MODEL = 'gemini-3.7-flash';
  // Model dự phòng khi model mặc định lỗi: rẻ, cùng nhà Gemini
  const BACKUP_MODEL = 'gemini-3.5-flash-lite';
  // Link đăng ký Kyma (link giới thiệu của tác giả). Đổi ở đây là đổi cả trang Cài đặt.
  const KYMA_SIGNUP_URL = 'https://kymaapi.com/r/NAMLAN';
  /** Nhà cung cấp AI cho phần dịch và hỏi đáp (đều nhận yêu cầu kiểu OpenAI /chat/completions). */
  const PROVIDERS = {
    kyma: { id: 'kyma', name: 'Kyma', base: 'https://kymaapi.com/v1', defaultModel: DEFAULT_MODEL, signupUrl: KYMA_SIGNUP_URL },
    gemini: { id: 'gemini', name: 'Google Gemini', base: 'https://generativelanguage.googleapis.com/v1beta/openai',
      defaultModel: 'gemini-flash-lite-latest', signupUrl: 'https://aistudio.google.com/apikey' },
  };
  // Model gợi ý cho phần dịch. "Kiểm key" còn tải thêm toàn bộ model của nhà cung cấp.
  const MODELS = [
    // Đo 27/11/2026 trên 10 câu khó (tests/quality/model_probe.js); phí theo từ quy từ lần đo model mặc định
    // 3.7 Flash: giá đang giảm 50% tới 31/12/2026 (Kyma), từ 01/01/2027 khoảng gấp đôi
    { id: 'gemini-3.7-flash', provider: 'kyma', label: 'Gemini 3.7 Flash · câu tự nhiên nhất, ít lỗi (mặc định)', usdPerWord: 0.0478 / 903 },
    { id: 'gemini-3.5-flash-lite', provider: 'kyma', label: 'Gemini 3.5 Flash Lite · tiết kiệm, rẻ hơn ~4 lần, bài dài đôi khi lỗi', usdPerWord: 0.0115 / 903 },
    { id: 'gemini-3-flash', provider: 'kyma', label: 'Gemini 3 Flash · chất lượng cao, đắt hơn ~1,7 lần', usdPerWord: 0.0815 / 903 },
    { id: 'gpt-oss-120b', provider: 'kyma', label: 'GPT-OSS 120B · rẻ nhất, câu kém mượt hơn', usdPerWord: 0.0103 / 903 },
    { id: 'gemini-flash-lite-latest', provider: 'gemini', label: 'Gemini Flash Lite (bản mới nhất) · nhanh (mặc định)', usdPerWord: 0 },
    { id: 'gemini-flash-latest', provider: 'gemini', label: 'Gemini Flash (bản mới nhất) · chất lượng cao hơn', usdPerWord: 0 },
  ];
  /** Đã có key cho nhà cung cấp đang chọn chưa. */
  const hasChatKey = (s) => !!(s && (s.provider === 'gemini' ? s.geminiKey : s.key));
  const chatProviderName = (s) => (s && s.provider === 'gemini' ? 'Google Gemini' : 'Kyma');
  const modelsFor = (provider) => MODELS.filter((m) => m.provider === (provider || 'kyma'));
  /** Lọc danh sách model trả về từ GET /models: chỉ giữ model chữ (bỏ embedding, giọng, ảnh, video…). */
  function chatModelIds(list, provider) {
    const arr = Array.isArray(list?.data) ? list.data : Array.isArray(list) ? list : [];
    const bad = /embed|rerank|tts|speech|transcri|whisper|image|imagen|veo|video|audio|live|aqa|vision-exp|moderation|realtime|computer-use|customtools/i;
    return [...new Set(arr
      .filter((m) => !m.type || m.type === 'language')
      .map((m) => String(m.id || '').replace(/^models\//, ''))
      .filter((id) => id && !bad.test(id) && (provider !== 'gemini' || /^gem/.test(id))))].sort();
  }
  // Thuật ngữ mặc định: giữ nguyên tiếng Anh. Người dùng sửa trong Cài đặt.
  // Thuật ngữ giữ nguyên tiếng Anh. Từ thông dụng (product, cloud, founder…) để model dịch sang tiếng Việt.
  const OLD_DEFAULT_GLOSSARY_V1 = ['MRR', 'ARR', 'SaaS', 'B2B', 'B2C', 'ICP', 'GTM', 'PMF', 'agent', 'AI agent', 'coding agent', 'prompt',
    'startup', 'founder', 'product', 'e-commerce', 'niche', 'skill', 'deploy', 'cloud', 'framework',
    'open source', 'frontend', 'backend', 'API', 'MVP', 'pricing', 'freemium', 'subscription', 'workflow', 'feedback'];
  const DEFAULT_GLOSSARY = [
    'MRR', 'ARR', 'SaaS', 'B2B', 'B2C', 'ICP', 'GTM', 'PMF', 'API', 'MVP', 'agent', 'AI agent', 'coding agent', 'prompt', 'startup',
  ].map((g) => ({ src: g, vi: '' }));

  /* ---------- Phụ đề YouTube (json3) → từ có mốc thời gian ---------- */

  /** json3 → danh sách từ {t, end, w}. Phụ đề tự động có mốc từng từ (tOffsetMs);
   *  phụ đề làm tay mỗi sự kiện một dòng → chia đều thời lượng cho các từ. */
  function json3ToWords(j) {
    const events = (j && j.events) || [];
    const words = [];
    for (const ev of events) {
      if (!ev.segs) continue;
      const t0 = (ev.tStartMs || 0) / 1000;
      const dur = (ev.dDurationMs || 0) / 1000;
      const segs = ev.segs.filter((s) => s.utf8 && s.utf8.trim() && s.utf8 !== '\n');
      if (!segs.length) continue;
      const hasOffsets = segs.length > 1 && segs.some((s) => s.tOffsetMs);
      if (hasOffsets) {
        segs.forEach((s, i) => {
          const t = t0 + (s.tOffsetMs || 0) / 1000;
          const next = segs[i + 1];
          // Từ cuối dòng: trình phát giữ dòng trên màn lâu hơn lúc nói, nên lấy tối đa 0,8 giây sau khi bắt đầu từ
          const end = next ? t0 + (next.tOffsetMs || 0) / 1000 : Math.min(t0 + dur, t + 0.8);
          for (const w of s.utf8.trim().split(/\s+/)) words.push({ t, end: Math.max(end, t + 0.05), w });
        });
      } else {
        const text = segs.map((s) => s.utf8).join('').replace(/\s+/g, ' ').trim();
        const ws = text.split(' ').filter(Boolean);
        const step = ws.length ? (dur || ws.length * 0.35) / ws.length : 0;
        ws.forEach((w, i) => words.push({ t: t0 + i * step, end: t0 + (i + 1) * step, w }));
      }
    }
    words.sort((a, b) => a.t - b.t);
    // Bỏ từ trùng do sự kiện chồng nhau (phụ đề tự động lặp dòng)
    const out = [];
    for (const w of words) {
      const last = out[out.length - 1];
      if (last && last.w === w.w && Math.abs(last.t - w.t) < 0.05) continue;
      out.push(w);
    }
    return out;
  }

  /** Gom từ thành câu phụ đề dễ đọc: cắt ở dấu câu; khi lặng > maxGap giây; khi đã đủ softWords từ thì cắt ở
   *  chỗ ngắt hơi (> softGap giây) hoặc trước từ nối; không quá maxLen giây hoặc maxWords từ. */
  const CONJ = new Set(['and', 'but', 'so', 'because', 'which', 'that', 'when', 'where', 'while', 'if', 'or', 'then', 'like', 'um', 'uh']);
  const END_RE = /[.!?]["')\]]?$/;
  const ABBR_RE = /^(mr|mrs|dr|vs|etc|e\.g|i\.e)\.$/i;
  const isEnd = (w) => END_RE.test(w) && !ABBR_RE.test(w);

  /** Gom từ thành câu phụ đề dễ đọc.
   *  - ">>" trong phụ đề YouTube = đổi người nói: luôn ngắt câu ở đó và bỏ ký hiệu.
   *  - Phụ đề có dấu câu: ngắt ở dấu câu; câu quá dài mới ngắt ở dấu phẩy hoặc chỗ ngắt hơi.
   *  - Phụ đề không dấu câu: đủ softWords từ thì ngắt ở chỗ ngắt hơi hoặc trước từ nối.
   *  - Không ngắt nếu trong 3 từ tới câu sẽ kết thúc (tránh mẩu đuôi 1–2 từ); mẩu < 1 giây, ≤ 3 từ được gộp vào câu bên cạnh. */
  // Lời đệm / lời đáp ngắn của người kia lẫn vào phụ đề tự động ("I want Right. people…", "how much Mhm.")
  const BACK_ALWAYS = /^(?:m+h+m+|mm+|mm-?hmm|uh-?huh|um+|uh+|hmm+|er+m?)[.,!…]*$/i;
  const BACK_WORD = /^(?:Right|Yeah|Yep|Yes|Okay|OK|Sure|Wow|Exactly|Totally|Absolutely|Cool|Nice|True|Correct)[.!]$/;
  /** Bỏ lời đệm khỏi danh sách từ (có mốc giờ). "Right." chỉ bỏ khi chen giữa câu đang nói dở. */
  function dropBackchannel(words) {
    const out = [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const bare = w.w.replace(/>>/g, '').trim();
      const prev = out[out.length - 1];
      const next = words[i + 1];
      const nextBare = next ? next.w.replace(/>>/g, '').trim() : '';
      let drop = BACK_ALWAYS.test(bare);
      if (!drop && BACK_WORD.test(bare)) {
        const prevOpen = !!prev && !/[.!?]$/.test(prev.w);   // câu trước còn dở
        const nextCont = !next || /^[a-z]/.test(nextBare);   // câu sau nối tiếp bằng chữ thường, hoặc hết lời
        drop = prevOpen || nextCont;
      }
      if (drop) {
        // giữ dấu đổi người nói ">>" cho từ kế tiếp
        if (w.w.includes('>>') && next) words[i + 1] = { ...next, w: '>> ' + next.w };
        continue;
      }
      out.push(w);
    }
    return out;
  }

  function groupSentences(words, opt = {}) {
    words = dropBackchannel(words);
    const ends = words.filter((x) => isEnd(x.w)).length;
    const punct = words.length > 0 && ends / words.length > 0.02;
    const maxGap = opt.maxGap ?? 0.7;
    const softGap = opt.softGap ?? (punct ? 0.45 : 0.25);
    const maxLen = opt.maxLen ?? (punct ? 9 : 7);
    const softWords = opt.softWords ?? (punct ? 15 : 9);
    const maxWords = opt.maxWords ?? (punct ? 26 : 18);
    const raw = [];
    let cur = [];
    let spk = 0;
    const flush = () => {
      if (!cur.length) return;
      const src = cur.map((x) => x.w).join(' ').replace(/\s+([,.!?;:])/g, '$1').trim();
      if (src && !/^\[.*\]$/.test(src)) raw.push({ start: round2(cur[0].t), end: round2(cur[cur.length - 1].end), src, spk });
      cur = [];
    };
    for (let i = 0; i < words.length; i++) {
      let w = words[i];
      if (w.w.includes('>>')) {
        flush(); spk++;
        const rest = w.w.replace(/>>/g, '').trim();
        if (!rest) continue;
        w = { ...w, w: rest };
      }
      const prev = cur[cur.length - 1];
      if (prev) {
        const gap = w.t - prev.end;
        const endsSoon = words.slice(i, i + 3).some((x) => isEnd(x.w) && !x.w.includes('>>'));
        const softHit = punct
          ? (gap > softGap || /[,;:]$/.test(prev.w))
          : (gap > softGap || CONJ.has(w.w.toLowerCase().replace(/[^a-z]/g, '')) || /[,;:]$/.test(prev.w));
        const soft = cur.length >= softWords && softHit && !endsSoon;
        const hard = gap > maxGap || w.end - cur[0].t > maxLen || cur.length >= maxWords;
        if (soft || hard) flush();
      }
      cur.push(w);
      if (isEnd(w.w)) flush();
    }
    flush();
    // Gộp mẩu quá ngắn (< 1 giây, ≤ 3 từ) vào câu trước cùng người nói, không thì vào câu sau
    const merged = [];
    for (let i = 0; i < raw.length; i++) {
      const x = raw[i];
      const nw = x.src.split(/\s+/).length;
      const prev = merged[merged.length - 1];
      const next = raw[i + 1];
      // Chỉ gộp khi mẩu ngắn không có đủ chỗ để hiện ít nhất 0,8 giây (câu sau tới quá sát)
      const room = (next ? next.start : Infinity) - x.start;
      const short = nw <= 3 && room < 0.8;
      const fits = (y) => y.src.split(/\s+/).length + nw <= maxWords + 4;
      // Lời xen ngắn của người khác chen giữa một câu đang nói dở ("Vercel >> That's amazing. >> is our…"):
      // nối hai nửa câu thành một dòng, lời xen để trong ngoặc
      const cut = prev && next && nw <= 3 && prev.spk !== x.spk && next.spk !== x.spk
        && !isEnd(prev.src.split(/\s+/).pop()) && /^[a-z]/.test(next.src)
        && x.start - prev.end < 0.8 && next.start - x.end < 0.8
        && prev.src.split(/\s+/).length + nw + next.src.split(/\s+/).length <= maxWords + 4;
      if (cut) {
        prev.src = `${prev.src} (${x.src}) ${next.src}`; prev.end = next.end; prev.spk = next.spk;
        i++;
      } else if (short && prev && prev.spk === x.spk && x.start - prev.end < 0.8 && fits(prev)) {
        prev.src = `${prev.src} ${x.src}`; prev.end = x.end;
      } else if (short && next && next.spk === x.spk && next.start - x.end < 0.8 && fits(next)) {
        next.src = `${x.src} ${next.src}`; next.start = x.start;
      } else merged.push({ ...x });
    }
    return fixTimings(merged.map((x, i) => ({ id: i + 1, start: x.start, end: x.end, src: x.src })));
  }

  /** Chỉnh mốc giờ (cũng dùng cho bản lưu của phiên bản cũ). Sửa tại chỗ và trả lại mảng. */
  function fixTimings(sents) {
    // Nối liền: kết thúc câu không vượt quá đầu câu sau; câu quá ngắn được kéo dài tới 1 giây nếu còn chỗ
    for (let i = 0; i < sents.length - 1; i++) {
      if (sents[i].end > sents[i + 1].start) sents[i].end = sents[i + 1].start;
      if (sents[i].end - sents[i].start < 1.0) sents[i].end = Math.min(sents[i].start + 1.0, sents[i + 1].start);
      // Vẫn dưới 1 giây vì câu sau tới quá sát: lùi đầu câu sau một chút (câu sau vẫn còn ≥ 1 giây)
      const need = sents[i].start + 1.0;
      if (sents[i].end < need && sents[i + 1].end - need >= 1.0) { sents[i + 1].start = round2(need); sents[i].end = round2(need); }
    }
    return sents;
  }

  /** Phụ đề song ngữ dạng SRT: mỗi câu một khối, tiếng Việt trên, tiếng Anh dưới (câu chưa dịch chỉ có tiếng Anh). */
  function toSrt(sents, vi) {
    const ts = (t) => {
      const ms = Math.max(0, Math.round(t * 1000));
      const p = (n, w = 2) => String(n).padStart(w, '0');
      return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
    };
    const blocks = [];
    for (const s of sents) {
      const end = Math.max(s.end, s.start + 0.3), dur = end - s.start;
      const parts = vi[s.id] ? splitCue(vi[s.id], s.src, { dur }) : [{ vi: '', src: s.src, from: 0, to: 1 }];
      for (const p of parts) {
        blocks.push([String(blocks.length + 1), `${ts(s.start + p.from * dur)} --> ${ts(s.start + p.to * dur)}`, ...(p.vi ? [p.vi] : []), p.src].join('\n'));
      }
    }
    return blocks.join('\n\n') + '\n';
  }

  /* ---------- Câu phụ đề quá dài: chia làm 2–3 phần hiện nối tiếp ---------- */

  // Tìm chỗ ngắt gần vị trí pos: ưu tiên sau dấu chấm, rồi dấu phẩy, rồi khoảng trắng; không ngắt trong ngoặc
  function cutAt(text, pos, min) {
    const span = Math.max(12, Math.round(text.length * 0.2));
    let best = -1, bestScore = Infinity;
    for (let i = Math.max(min + 1, pos - span); i < Math.min(text.length - 1, pos + span); i++) {
      if (text[i] !== ' ') continue;
      const before = text.slice(0, i);
      if ((before.match(/\(/g) || []).length > (before.match(/\)/g) || []).length) continue;
      const rank = /[.!?…]$/.test(before) ? 0 : /[,;:)]$/.test(before) ? 1 : 2;
      const score = rank * span + Math.abs(i - pos);
      if (score < bestScore) { bestScore = score; best = i; }
    }
    return best;
  }
  function cutText(text, fracs) {
    const parts = [];
    let start = 0;
    for (const f of fracs) {
      const p = cutAt(text, Math.round(text.length * f), start + 8);
      if (p <= start) continue;
      parts.push(text.slice(start, p).trim());
      start = p + 1;
    }
    parts.push(text.slice(start).trim());
    return parts.filter(Boolean);
  }
  /** Câu Việt dài hơn maxChars (khoảng 2 dòng phụ đề) chia làm 2–3 phần, mỗi phần hiện ít nhất 1,2 giây.
   *  Trả [{vi, src, from, to}], from/to là tỉ lệ thời lượng câu (0–1). Câu tiếng Anh chia theo cùng tỉ lệ. */
  const MIN_PART_SEC = 1.2;
  function splitCue(vi, src, { maxChars = 110, dur = Infinity } = {}) {
    vi = String(vi || ''); src = String(src || '');
    const one = [{ vi, src, from: 0, to: 1 }];
    if (!(dur > 0)) return one;
    // Thử chia nhiều phần nhất có thể (tối đa 3); phần nào hiện chưa tới 1,2 giây thì chia ít phần hơn
    for (let n = Math.min(3, Math.ceil(vi.length / maxChars), Math.floor(dur / MIN_PART_SEC)); n >= 2; n--) {
      const viParts = cutText(vi, Array.from({ length: n - 1 }, (_, k) => (k + 1) / n));
      if (viParts.length < 2) continue;
      const total = viParts.reduce((a, p) => a + p.length, 0);
      let acc = 0;
      const bounds = viParts.map((p) => { const from = acc / total; acc += p.length; return [from, acc / total]; });
      bounds[bounds.length - 1][1] = 1;
      if (bounds.some(([a, b]) => (b - a) * dur < MIN_PART_SEC)) continue;
      // Câu tiếng Anh không chia được cùng số phần: giữ nguyên cả câu (không lặp câu Anh ở nhiều phần)
      const srcParts = cutText(src, bounds.slice(0, -1).map((b) => b[1]));
      if (srcParts.length !== viParts.length) return one;
      return viParts.map((v, k) => ({ vi: v, src: srcParts[k], from: bounds[k][0], to: bounds[k][1] }));
    }
    return one;
  }

  function round2(x) { return Math.round(x * 100) / 100; }

  /** Tìm câu đang phát tại thời điểm t (tìm nhị phân). Trả chỉ số hoặc -1. */
  function findAt(sents, t) {
    let lo = 0, hi = sents.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (sents[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (ans < 0) return -1;
    // Giữ câu thêm tối đa 1,5 giây sau end nếu câu sau chưa tới (đọc kịp)
    if (t <= sents[ans].end + 1.5) return ans;
    return -1;
  }

  /* ---------- Hàng đợi dịch: đi trước chỗ đang xem ---------- */

  /** Chọn lô kế tiếp: lô chứa vị trí đang xem trước, rồi phía sau, rồi phía trước.
   *  doneIds: Set id đã dịch (hoặc đang dịch). Trả mảng câu (tối đa size). */
  function nextBatch(sents, doneIds, position, size = 40, firstSize = 10) {
    if (!sents.length) return [];
    let idx = sents.findIndex((s) => s.end >= position);
    if (idx < 0) idx = sents.length - 1;
    const order = [];
    for (let i = idx; i < sents.length; i++) order.push(i);
    for (let i = idx - 1; i >= 0; i--) order.push(i);
    const startI = order.find((i) => !doneIds.has(sents[i].id));
    if (startI === undefined) return [];
    // Lô ngay tại chỗ đang xem mà chưa có câu nào xong gần đó → lô nhỏ cho nhanh
    const nearDone = sents.slice(idx, idx + 3).some((s) => doneIds.has(s.id));
    const n = !nearDone && startI === idx ? firstSize : size;
    const batch = [];
    const forward = startI >= idx;
    for (let i = startI; forward ? i < sents.length : i >= 0; forward ? i++ : i--) {
      if (doneIds.has(sents[i].id)) break;
      batch.push(sents[i]);
      if (batch.length >= n) break;
    }
    return forward ? batch : batch.reverse();
  }

  /** Số giây đã dịch sẵn phía trước vị trí đang xem. */
  function bufferAhead(sents, doneIds, position) {
    let i = sents.findIndex((s) => s.end >= position);
    if (i < 0) return 0;
    let last = position;
    for (; i < sents.length && doneIds.has(sents[i].id); i++) last = sents[i].end;
    return Math.max(0, last - position);
  }

  /* ---------- Thuật ngữ, câu lệnh cho model ---------- */

  /** Đọc bảng thuật ngữ dạng chữ: mỗi dòng "gốc" (giữ nguyên) hoặc "gốc = cách dịch". */
  function parseGlossary(text) {
    return String(text || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => {
      const m = l.split(/\s*=\s*/);
      return { src: m[0], vi: m.slice(1).join('=').trim() };
    });
  }
  function glossaryToText(g) { return g.map((x) => (x.vi ? `${x.src} = ${x.vi}` : x.src)).join('\n'); }
  function glossaryForPrompt(g) {
    const keep = g.filter((x) => !x.vi).map((x) => x.src);
    const map = g.filter((x) => x.vi).map((x) => `${x.src} → ${x.vi}`);
    let s = '';
    if (keep.length) s += `Giữ nguyên tiếng Anh, không dịch: ${keep.join(', ')}. `;
    if (map.length) s += `Dịch cố định: ${map.join('; ')}. `;
    return s;
  }

  function fmtTime(sec) {
    sec = Math.max(0, Math.floor(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  }
  function parseTime(str) {
    const p = String(str).split(':').map(Number);
    if (p.some(isNaN)) return null;
    return p.reduce((a, b) => a * 60 + b, 0);
  }

  function contextMessages(title, sents) {
    const text = sents.slice(0, 400).map((s) => s.src).join(' ');
    return [
      { role: 'system', content: 'Bạn chuẩn bị dịch phụ đề một video tiếng Anh sang tiếng Việt cho người Việt ít tiếng Anh đang tự học. Đọc lời thoại và trả về DUY NHẤT một JSON: {"chu_de":"...","nguoi_noi":"ai đang nói, vai trò","xung_ho":"cách xưng hô tiếng Việt nên dùng","thuat_ngu":[{"goc":"...","dich_hoac_giu":"..."}]}. thuat_ngu: tối đa 25 từ chuyên ngành trong video; tên riêng, sản phẩm, thuật ngữ công nghệ phổ biến thì giữ nguyên.' },
      { role: 'user', content: `Tiêu đề: ${title || '(không rõ)'}\nLời thoại:\n${text}` },
    ];
  }

  const VI_ONLY = 'Chỉ viết tiếng Việt có dấu đầy đủ bằng chữ Latin; tuyệt đối không chèn chữ Trung, Nhật, Hàn.';
  // Cụm hay bị dịch sai ở mọi vòng kiểm (QA 30/11: "Among other things" thành "Nói một cách dễ hiểu" / "Trên hết")
  const PHRASES = 'Cụm cố định dịch đúng nghĩa: "among other things" = "cùng nhiều điều khác" / "ngoài những điều khác" (không phải "trên hết", "nói một cách dễ hiểu"); "above all" = "trên hết"; "in other words" = "nói cách khác".';
  const CJK = /[぀-ヿ㐀-鿿가-힯豈-﫿]/;
  const CJK_ALL = /[぀-ヿ㐀-鿿가-힯豈-﫿]+/g;
  const VI_MARK = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
  // Model trả về chữ không dấu. Câu ngắn (4–7 chữ): không có dấu nào. Đoạn dài hơn: dưới 15% số chữ có dấu
  // (tiếng Việt bình thường khoảng 60–70%; đoạn nhiều tên riêng tiếng Anh vẫn trên 30%), để một chữ "đ" lẻ không lọt
  const unaccented = (vi) => {
    // Chỉ đếm chữ viết thường: tên riêng viết hoa (Paul Graham, Y Combinator…) vốn không có dấu
    let t = String(vi).normalize('NFC');
    if (t === t.toUpperCase()) t = t.toLowerCase(); // cả đoạn viết hoa thì vẫn đếm
    const words = (t.match(/[\p{L}]{2,}/gu) || []).filter((w) => w[0] === w[0].toLowerCase());
    if (words.length < 4) return false;
    const marked = words.filter((w) => VI_MARK.test(w)).length;
    return words.length < 8 ? marked === 0 : marked / words.length < 0.15;
  };
  // Từ đệm model còn để lại ("Mmm.", "Mhm") — chỉ bỏ khi câu còn chữ khác
  const FILLER = /(^|[\s(…])(?:m{2,}h?m*|mhm+|hmm+|ừm+|uh+m*|um+)[.,!…]*(?=\s|$)/giu;
  const FILLER_PAREN = /\s*\((?:m{2,}h?m*|mhm+|hmm+|uh+m*|um+|ừ+m*)[.,!…]*\)/giu;
  // Chỉ cho phụ đề: lời đáp ngắn của người kia đã dịch, nằm trong ngoặc ("(Đúng vậy.)", "(Host: Ừm.)")
  const BACK_PAREN = /\s*\((?:[\p{L} ]{0,12}:\s*)?(?:ừ+m*|ờ+|ừ|vâng|dạ|đúng(?: vậy| rồi| thế)?|chắc chắn rồi|chắc chắn|chà|ok|okay)[.,!…]*\)/giu;
  const stripFillers = (vi, video = false) => {
    let t = vi.replace(FILLER_PAREN, '');
    if (video) t = t.replace(BACK_PAREN, '');
    t = t.replace(FILLER, '$1').replace(/\s{2,}/g, ' ').trim();
    return /[\p{L}\d]/u.test(t) ? t : vi;
  };
  /** Bỏ từ đệm còn sót trong bản dịch phụ đề đã lưu (bản cũ). */
  const cleanVi = (vi) => (typeof vi === 'string' && vi ? stripFillers(vi, true) : vi);
  /** Bản dịch đã lưu còn dùng được không (bỏ bản lẫn chữ Trung/Nhật/Hàn hoặc mất dấu). */
  const goodVi = (vi) => typeof vi === 'string' && !!vi.trim() && !CJK.test(vi) && !unaccented(vi);

  function translateMessages({ title, ctx, glossary, prev, batch }) {
    const sys = [
      'Bạn dịch phụ đề video tiếng Anh sang tiếng Việt cho người ít tiếng Anh đang học. Dịch tự nhiên, dễ hiểu, đúng ngữ cảnh và đúng nghĩa chuyên ngành; câu ngắn gọn để kịp đọc trên phụ đề.',
      `Video: ${title || '(không rõ)'}.`,
      ctx ? `Ngữ cảnh: ${JSON.stringify(ctx)}.` : '',
      glossaryForPrompt(glossary || []),
      'Phụ đề tự động có thể thiếu dấu câu, viết thường hoặc nghe nhầm vài từ: hiểu theo ngữ cảnh mà dịch.',
      'Một câu dài có thể bị chia thành nhiều mẩu liên tiếp: mỗi mẩu chỉ dịch đúng phần nghĩa của chính nó, không dồn ý của mẩu sau vào mẩu trước, không lặp lại phần đã dịch ở mẩu bên cạnh; đọc nối các mẩu phải thành câu trôi chảy và đúng nghĩa gốc (giữ đủ các từ chỉ mức độ như "one of" = "một trong những").',
      'Từ tiếng Anh thông dụng (product, cloud, founder, deploy, niche, software…) phải dịch sang tiếng Việt dễ hiểu; chỉ giữ nguyên tên riêng và các thuật ngữ trong danh sách giữ nguyên.',
      'Phần trong ngoặc đơn giữa câu là lời xen ngắn của người khác: dịch và giữ trong ngoặc, đúng vị trí.',
      'Xưng hô cố định suốt video: người nói xưng "tôi"; gọi người đối diện là "anh" (hoặc "chị" nếu rõ là nữ), gọi khán giả là "bạn". Không dùng "em", không đổi cách xưng hô giữa các câu. "You" nói chung (không chỉ riêng ai, như "you will want…", "you have to…") dịch là "bạn" hoặc lược đi, không dùng "anh"; khi cùng chỉ một người thì trong một câu không trộn "anh" với "bạn".',
      'Lời nói tự nhiên có tiếng ngập ngừng, lặp từ, câu bỏ dở rồi nói lại (vd. "You will want… I think the answer is…", "And you… So, you said…", "I, I, I think") và cụm đệm (you know, I mean, like khi chỉ để đệm): chỉ lược những phần này khi bỏ đi vẫn giữ nguyên nghĩa. Luôn giữ phủ định, điều kiện, mức độ ("kind of expensive" = "hơi đắt") và nội dung người nói tự sửa ("I mean revenue, not profit" = "ý tôi là doanh thu, không phải lợi nhuận"). Mẩu bị phụ đề cắt giữa câu không phải câu bỏ dở: vẫn dịch đủ phần nghĩa của nó. Không thêm ý người nói không nói. Không dịch "you know" đệm thành "bạn biết đấy", không viết kiểu "Và anh... Vậy,". Không trả bản dịch rỗng.',
      'Viết hoa chữ đầu mẩu nào bắt đầu một câu mới, thêm dấu câu hợp lý. Bỏ các ký hiệu như ">>", "[Music]" và từ đệm vô nghĩa (um, uh, mhm, mmm).',
      PHRASES,
      VI_ONLY,
      'Dịch từng câu theo id, không gộp, không bỏ câu, không thêm giải thích.',
      prev && prev.length ? `Vài câu ngay trước (để giữ mạch): ${JSON.stringify(prev)}.` : '',
      'Trả về DUY NHẤT JSON mảng [{"id": số, "vi": "..."}].',
    ].filter(Boolean).join(' ');
    return [
      { role: 'system', content: sys },
      { role: 'user', content: JSON.stringify(batch.map((s) => ({ id: s.id, src: s.src }))) },
    ];
  }

  function qaMessages({ title, kind, sents, blocks, question, history }) {
    let body;
    if (kind === 'page') body = (blocks || []).map((b, i) => `[đoạn ${i + 1}] ${b}`).join('\n');
    else body = (sents || []).map((s) => `[${fmtTime(s.start)}] ${s.src}`).join('\n');
    const sys = kind === 'page'
      ? 'Bạn là trợ lý học tập. Trả lời bằng tiếng Việt, ngắn gọn, dễ hiểu, CHỈ dựa trên nội dung bài viết dưới đây. Dẫn số đoạn dạng [đoạn N] khi trích ý. Nếu bài không nói về điều được hỏi, trả lời đúng câu: "Bài viết không nói về điều này." rồi có thể gợi ý ngắn.'
      : 'Bạn là trợ lý học tập. Trả lời bằng tiếng Việt, ngắn gọn, dễ hiểu, CHỈ dựa trên lời thoại video dưới đây. Mỗi ý quan trọng kèm mốc thời gian dạng [m:ss] (hoặc [h:mm:ss]) lấy đúng từ lời thoại, đặt ở nơi ý đó được nói. Nếu video không nói về điều được hỏi, trả lời đúng câu: "Video không nói về điều này." rồi có thể gợi ý ngắn. Giữ nguyên thuật ngữ tiếng Anh phổ biến.';
    const msgs = [{ role: 'system', content: `${sys}\n\nTiêu đề: ${title || ''}\n\n${body}` }];
    for (const h of (history || []).slice(-6)) msgs.push(h);
    msgs.push({ role: 'user', content: question });
    return msgs;
  }

  /** Chia các đoạn bài viết thành lô vừa phải: model rẻ hay trả chữ không dấu khi phải viết một lô quá dài. */
  function pageChunks(blocks, { maxChars = 4000, maxBlocks = 20 } = {}) {
    const out = [];
    let cur = [], n = 0;
    for (const b of blocks) {
      if (cur.length && (n + b.src.length > maxChars || cur.length >= maxBlocks)) { out.push(cur); cur = []; n = 0; }
      cur.push(b); n += b.src.length;
    }
    if (cur.length) out.push(cur);
    return out;
  }

  function pageMessages({ title, glossary, blocks }) {
    return [
      { role: 'system', content: ['Dịch các đoạn văn của một bài viết tiếng Anh sang tiếng Việt tự nhiên, dễ hiểu cho người ít tiếng Anh, đúng ngữ cảnh chuyên ngành.', `Bài: ${title || ''}.`, glossaryForPrompt(glossary || []), 'Giữ nguyên tên riêng, mã, đường link. Dịch từng đoạn theo id, không gộp, không bỏ.', PHRASES, VI_ONLY, 'Trả về DUY NHẤT JSON mảng [{"id": số, "vi": "..."}].'].join(' ') },
      { role: 'user', content: JSON.stringify(blocks.map((b) => ({ id: b.id, src: b.src }))) },
    ];
  }

  /** Lấy JSON từ câu trả lời model (bỏ ```json, chữ thừa). Ném lỗi nếu không có. */
  function parseJsonLoose(text) {
    const t = String(text || '').replace(/^```(?:json)?\s*|```\s*$/gm, '').trim();
    try { return JSON.parse(t); } catch (e) { /* tìm khối JSON */ }
    const a = t.indexOf('['), o = t.indexOf('{');
    const start = a >= 0 && (o < 0 || a < o) ? a : o;
    if (start < 0) throw new Error('Không có JSON trong câu trả lời');
    const close = t[start] === '[' ? ']' : '}';
    const end = t.lastIndexOf(close);
    return JSON.parse(t.slice(start, end + 1));
  }

  /** Ghép kết quả dịch: trả {map: {id: vi}, missing: [id]}. Bỏ id lạ, bỏ chuỗi rỗng.
   *  strict: coi bản dịch lẫn chữ Trung/Nhật/Hàn hoặc mất hết dấu tiếng Việt là thiếu (để dịch lại);
   *  không strict thì bỏ chữ Trung/Nhật/Hàn đi và nhận bản dịch. (rejectCJK = tên cũ của strict) */
  /** Bản dịch lệch hẳn độ dài so với câu gốc (dấu hiệu model đặt nhầm bản dịch của câu bên cạnh). */
  function lengthMismatch(src, vi) {
    const n = String(src).split(/\s+/).filter(Boolean).length;
    const m = String(vi).split(/\s+/).filter(Boolean).length;
    return (n >= 8 && m < n * 0.3) || (m > Math.max(14, n * 4));
  }

  function mergeTranslations(batch, arr, { strict = false, rejectCJK = false, video = false } = {}) {
    strict = strict || rejectCJK;
    const want = new Set(batch.map((s) => s.id));
    const srcOf = new Map(batch.filter((s) => s.src).map((s) => [s.id, s.src]));
    const map = {};
    for (const o of Array.isArray(arr) ? arr : []) {
      const id = Number(o && o.id);
      let vi = o && typeof o.vi === 'string' ? o.vi.trim() : '';
      if (CJK.test(vi)) {
        if (strict) continue;
        vi = vi.replace(CJK_ALL, '').replace(/\s{2,}/g, ' ').trim();
      }
      if (unaccented(vi)) continue; // bản mất dấu không bao giờ nhận, kể cả lần thử cuối
      if (vi) vi = stripFillers(vi, video);
      // Phụ đề: model có lúc trả lệch câu (bản dịch của câu bên cạnh, QA 28/11 phút cuối video Vercel). Bản dịch quá
      // ngắn hoặc quá dài so với câu gốc thì coi là lệch và dịch lại; lần thử cuối (không strict) vẫn nhận.
      if (strict && video && vi && srcOf.has(id) && lengthMismatch(srcOf.get(id), vi)) continue;
      if (want.has(id) && vi) map[id] = vi;
    }
    return { map, missing: batch.filter((s) => !(s.id in map)).map((s) => s.id) };
  }

  function estimateUsd(wordCount, model) {
    const m = MODELS.find((x) => x.id === model);
    return m ? wordCount * m.usdPerWord : null;
  }
  function countWords(sents) { return sents.reduce((n, s) => n + s.src.split(/\s+/).length, 0); }

  /** Hệ số tốc độ đọc lồng tiếng: độ dài ước tính ÷ thời lượng câu, giới hạn [0.9, 1.6]. */
  function speechRate(vi, durSec, playbackRate = 1) {
    const syll = String(vi).split(/\s+/).filter(Boolean).length; // tiếng Việt: mỗi chữ một âm tiết
    const natural = syll / 4.2; // khoảng 4,2 âm tiết mỗi giây ở tốc độ 1
    const k = durSec > 0 ? natural / durSec : 1;
    return Math.min(1.6, Math.max(0.9, k)) * playbackRate;
  }

  /** Mốc thời gian trong câu trả lời: [m:ss] hoặc [h:mm:ss] → giây. */
  function extractTimestamps(text) {
    const out = [];
    const re = /\[(\d{1,2}:\d{2}(?::\d{2})?)\]/g;
    let m;
    while ((m = re.exec(text))) out.push({ raw: m[0], sec: parseTime(m[1]) });
    return out;
  }

  const api = {
    DEFAULT_MODEL, BACKUP_MODEL, MODELS, splitCue, PROVIDERS, KYMA_SIGNUP_URL, modelsFor, chatModelIds, hasChatKey, chatProviderName, DEFAULT_GLOSSARY, OLD_DEFAULT_GLOSSARY_V1, json3ToWords, pageChunks, dropBackchannel, groupSentences, findAt, nextBatch, bufferAhead,
    parseGlossary, glossaryToText, glossaryForPrompt, fmtTime, parseTime, contextMessages, translateMessages,
    qaMessages, pageMessages, parseJsonLoose, mergeTranslations, lengthMismatch, goodVi, cleanVi, fixTimings, toSrt, estimateUsd, countWords, speechRate, extractTimestamps,
  };
  root.PhiloCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
