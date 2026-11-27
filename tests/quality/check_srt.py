"""Chấm tự động file phụ đề song ngữ Philomath xuất ra (nút "Xuất phụ đề" ở side panel). Không gọi API, không tốn phí.

python -I tests/quality/check_srt.py <file.srt> [thư mục ra]

Bắt các lỗi máy kiểm được: câu chưa dịch, lẫn chữ Trung/Nhật/Hàn, mất dấu, còn ">>"/[Music]/từ đệm,
bản dịch lặp ý câu bên cạnh, độ dài bất thường so với tiếng Anh, còn nhiều chữ tiếng Anh, câu hiện quá ngắn,
dòng quá dài, mốc giờ chồng nhau. Ra: bao-cao.md (tóm tắt + danh sách câu nghi lỗi) và cau.tsv (mọi câu, để chấm nghĩa).
"""
import re, sys
sys.stdout.reconfigure(encoding="utf-8")
from pathlib import Path

src = Path(sys.argv[1])
out = Path(sys.argv[2]) if len(sys.argv) > 2 else src.parent
out.mkdir(parents=True, exist_ok=True)

VI_MARK = re.compile(r"[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]", re.I)
CJK = re.compile(r"[぀-ヿ㐀-鿿가-힯豈-﫿]")
FILLER = re.compile(r"(^|\s)(m{2,}h?m*|mhm+|hmm+|um+|uh+)[.,!…]*(?=\s|$)", re.I)
# Tên riêng và thuật ngữ được phép giữ tiếng Anh (bảng mặc định + tên hay gặp)
KEEP = set("""mrr arr saas b2b b2c icp gtm pmf api mvp agent agents ai coding prompt prompts startup startups agentic
vercel next.js nextjs aws google cloud openai chatgpt claude gpt github react javascript typescript python v0 ok
guillermo rauch delphi shopify amazon microsoft apple meta facebook youtube x twitter linkedin sf silicon valley""".split())

def ts(t):
    h, m, rest = t.split(":"); s, ms = rest.split(",")
    return int(h) * 3600 + int(m) * 60 + int(s) + int(ms) / 1000

cues = []
for block in re.split(r"\n\s*\n", src.read_text(encoding="utf-8-sig").strip()):
    lines = [l for l in block.splitlines() if l.strip()]
    if len(lines) < 3 or "-->" not in lines[1]:
        continue
    a, b = [x.strip() for x in lines[1].split("-->")]
    body = lines[2:]
    en = body[-1]; vi = " ".join(body[:-1]).strip()
    cues.append({"n": int(lines[0]), "start": ts(a), "end": ts(b), "en": en, "vi": vi})

def fmt(t):
    t = int(t); return f"{t // 3600}:{t % 3600 // 60:02d}:{t % 60:02d}" if t >= 3600 else f"{t // 60}:{t % 60:02d}"

def words(s):
    return re.findall(r"[\wÀ-ỹ']+", s.lower())

issues = {k: [] for k in ["chua_dich", "chu_trung", "mat_dau", "ky_hieu", "tu_dem", "lap_y", "do_dai", "con_tieng_anh", "hien_ngan", "dong_dai", "chong_gio"]}
NAMES = {"chua_dich": "Câu chưa dịch", "chu_trung": "Lẫn chữ Trung/Nhật/Hàn", "mat_dau": "Mất dấu tiếng Việt",
         "ky_hieu": 'Còn ">>" hoặc [Music]', "tu_dem": "Còn từ đệm (Mmm, um…)", "lap_y": "Lặp ý câu bên cạnh",
         "do_dai": "Độ dài bất thường so với tiếng Anh", "con_tieng_anh": "Còn nhiều chữ tiếng Anh",
         "hien_ngan": "Hiện dưới 1 giây", "dong_dai": "Dòng tiếng Việt quá dài (> 110 ký tự)", "chong_gio": "Mốc giờ chồng câu sau"}

for i, c in enumerate(cues):
    vi, en = c["vi"], c["en"]
    tag = lambda k, why="": issues[k].append((c, why))
    if not vi:
        tag("chua_dich"); continue
    if CJK.search(vi): tag("chu_trung")
    if len(re.findall(r"[A-Za-z]{2,}", vi)) >= 4 and not VI_MARK.search(vi): tag("mat_dau")
    if ">>" in vi or re.search(r"\[(music|applause|laughter)\]", vi, re.I): tag("ky_hieu")
    if FILLER.search(vi): tag("tu_dem")
    if i > 0 and cues[i - 1]["vi"]:
        a, b = words(cues[i - 1]["vi"]), words(vi)
        grams = lambda w: {" ".join(w[j:j + 4]) for j in range(len(w) - 3)}
        common = grams(a) & grams(b)
        if common: tag("lap_y", "trùng: " + sorted(common, key=len)[-1])
    r = len(vi) / max(1, len(en))
    if len(en) >= 25 and (r > 2.6 or r < 0.45): tag("do_dai", f"tỉ lệ {r:.1f}")
    eng = [w for w in re.findall(r"[A-Za-z][A-Za-z.'-]+", vi) if not VI_MARK.search(w) and w.lower().strip(".'") not in KEEP and len(w) > 2]
    # chữ tiếng Anh thật: có trong câu gốc
    eng = [w for w in eng if w.lower().strip(".'") in en.lower()]
    if len(eng) >= 3: tag("con_tieng_anh", ", ".join(eng[:6]))
    if c["end"] - c["start"] < 0.99: tag("hien_ngan", f"{c['end'] - c['start']:.2f} giây")
    if len(vi) > 110: tag("dong_dai", f"{len(vi)} ký tự")
    if i + 1 < len(cues) and c["end"] > cues[i + 1]["start"] + 0.01: tag("chong_gio")

n = len(cues)
dur = (cues[-1]["end"] - cues[0]["start"]) if cues else 0
bad = {id(c) for k in ["chua_dich", "chu_trung", "mat_dau", "ky_hieu", "tu_dem", "lap_y", "con_tieng_anh"] for c, _ in issues[k]}
md = [f"# Chấm tự động phụ đề: {src.name}", "", f"- Số câu: {n}; thời lượng phụ đề {fmt(dur)}",
      f"- Câu dính ít nhất một lỗi nội dung (máy bắt được): {len(bad)} ({100 * len(bad) / max(1, n):.1f}%)", "",
      "| Loại lỗi | Số câu | Tỉ lệ |", "|---|---|---|"]
for k, v in issues.items():
    md.append(f"| {NAMES[k]} | {len(v)} | {100 * len(v) / max(1, n):.1f}% |")
md.append("")
for k, v in issues.items():
    if not v: continue
    md += [f"## {NAMES[k]} ({len(v)})", ""]
    for c, why in v[:40]:
        md.append(f"- **{fmt(c['start'])}** EN: {c['en']}  \n  VI: {c['vi'] or '(trống)'}" + (f"  \n  _{why}_" if why else ""))
    if len(v) > 40: md.append(f"- … và {len(v) - 40} câu nữa")
    md.append("")
(out / "bao-cao.md").write_text("\n".join(md), encoding="utf-8")
(out / "cau.tsv").write_text("\n".join(f"{c['n']}\t{fmt(c['start'])}\t{c['en']}\t{c['vi']}" for c in cues), encoding="utf-8")
print("\n".join(md[:8 + len(issues)]))
print(f"\nĐã ghi: {out / 'bao-cao.md'} và {out / 'cau.tsv'}")
