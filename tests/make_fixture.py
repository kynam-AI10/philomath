"""Dựng dữ liệu kiểm đầu-cuối từ một video trên máy (không đưa vào repo: video có bản quyền).

python tests/make_fixture.py <video.mp4> <thư mục ra> [giây bắt đầu=600] [thời lượng=120]

Ra: fixture.mp4 (480p), timedtext-asr.json3 (giống phụ đề tự động YouTube: chữ thường,
không dấu câu, mốc từng từ, dòng chồng nhau), words.json (lời gốc có dấu câu để đối chiếu).
Cần: ffmpeg, faster-whisper (GPU nếu có).
"""
import json, os, re, site, subprocess, sys
from pathlib import Path

src, out = sys.argv[1], Path(sys.argv[2])
start = float(sys.argv[3]) if len(sys.argv) > 3 else 600
dur = float(sys.argv[4]) if len(sys.argv) > 4 else 120
out.mkdir(parents=True, exist_ok=True)

subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(start), "-t", str(dur), "-i", src, "-vf", "scale=-2:480",
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "30", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart",
                str(out / "fixture.mp4")], check=True)
subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(out / "fixture.mp4"), "-vn", "-ac", "1", "-ar", "16000", str(out / "a.wav")], check=True)

for sp in site.getsitepackages() + [site.getusersitepackages()]:
    for b in Path(sp, "nvidia").glob("*/bin"):
        try:
            os.add_dll_directory(str(b)); os.environ["PATH"] = str(b) + os.pathsep + os.environ["PATH"]
        except OSError:
            pass
from faster_whisper import WhisperModel
try:
    m = WhisperModel("large-v3", device="cuda", compute_type="float16")
except Exception:
    m = WhisperModel("small", device="cpu", compute_type="int8")
segs, _ = m.transcribe(str(out / "a.wav"), language="en", vad_filter=True, word_timestamps=True, beam_size=5)
words = [{"t": w.start, "end": w.end, "w": w.word.strip()} for s in segs for w in s.words if w.word.strip()]
(out / "words.json").write_text(json.dumps(words, ensure_ascii=False, indent=0), encoding="utf-8")

# Phụ đề tự động kiểu YouTube: mỗi dòng ~7 từ; dòng hiện tới khi dòng sau xong (chồng thời gian)
events = []
lines = [words[i:i + 7] for i in range(0, len(words), 7)]
for i, ln in enumerate(lines):
    t0 = ln[0]["t"]
    nxt_end = lines[i + 1][-1]["end"] if i + 1 < len(lines) else ln[-1]["end"] + 2
    segs_ = []
    for j, w in enumerate(ln):
        txt = re.sub(r"[^\w'\-]", "", w["w"]).lower()
        if not txt:
            continue
        seg = {"utf8": (" " if j else "") + txt, "acAsrConf": 0}
        if j:
            seg["tOffsetMs"] = int(round((w["t"] - t0) * 1000))
        segs_.append(seg)
    events.append({"tStartMs": int(round(t0 * 1000)), "dDurationMs": int(round((nxt_end - t0) * 1000)), "wWinId": 1, "segs": segs_})
    events.append({"tStartMs": int(round(ln[-1]["end"] * 1000)), "dDurationMs": 10, "wWinId": 1, "aAppend": 1, "segs": [{"utf8": "\n"}]})
json3 = {"wireMagic": "pb3", "pens": [{}], "wsWinStyles": [{}], "wpWinPositions": [{}], "events": [{"tStartMs": 0, "dDurationMs": int(dur * 1000), "id": 1, "wpWinPosId": 1, "wsWinStyleId": 1}] + events}
(out / "timedtext-asr.json3").write_text(json.dumps(json3), encoding="utf-8")
os.remove(out / "a.wav")
print(f"{len(words)} từ, {len(lines)} dòng phụ đề → {out}")
