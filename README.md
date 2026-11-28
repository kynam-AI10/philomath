<p align="center"><img src="extension/icons/icon128.png" width="72" alt="Philomath"></p>

<h1 align="center">Philomath</h1>
<p align="center"><b>Học từ video và bài viết tiếng Anh bằng tiếng Việt.</b><br>Phụ đề dịch theo ngữ cảnh, đúng thuật ngữ, hiện đúng lúc người nói. Có hỏi đáp, ghi chú và lồng tiếng (thử nghiệm).</p>

---

*English: Philomath is a Chrome/Edge extension that turns English YouTube videos and articles into Vietnamese. It translates the whole video in context (with a glossary for technical terms), stays ahead of playback so subtitles never lag, and adds Vietnamese voice-over, Q&A with clickable timestamps, and notes. Bring your own [Kyma](https://kymaapi.com/r/NAMLAN) or free Google Gemini API key. MIT licensed.*

## Vì sao làm

Nhiều video và tài liệu hay chỉ có tiếng Anh. Bật "Tự động dịch" của YouTube thì dịch từng câu rời, sai thuật ngữ chuyên ngành, có lúc chậm hơn hình nên mất mạch xem. Philomath làm khác ở hai chỗ:

1. **Hiểu cả video trước khi dịch.** Rút chủ đề, người nói, cách xưng hô và thuật ngữ, rồi mới dịch từng đoạn. Các từ như "MRR", "agent", "SaaS" được giữ đúng theo bảng thuật ngữ bạn chọn.
2. **Luôn dịch đi trước chỗ đang xem.** Phụ đề tiếng Việt hiện cùng lúc với câu gốc. Tua tới đâu thì dịch chỗ đó trước.

## Làm được gì

| | |
|---|---|
| 🎬 **Phụ đề Việt trên YouTube** | Bấm nút **VI** trên trình phát. Song ngữ hoặc chỉ tiếng Việt, chỉnh cỡ chữ được |
| 🔊 **Lồng tiếng Việt** (thử nghiệm) | Tiếng gốc nhỏ lại, giọng Việt đọc theo từng câu. Tạm dừng, tua, đổi tốc độ đều theo kịp |
| 💬 **Hỏi đáp** | Hỏi bằng tiếng Việt về nội dung. Câu trả lời có mốc thời gian, bấm vào là nhảy tới đoạn đó |
| 📝 **Ghi chú** | Lưu câu thoại hay câu trả lời bằng một bấm, xuất ra Markdown |
| 📄 **Dịch bài viết** | Song ngữ từng đoạn ngay trên trang, phần đang đọc được dịch trước |
| ✍️ **Dịch đoạn bôi đen** | Bôi đen một câu ở bất kỳ trang nào, bấm `Alt+W`, bản dịch hiện ngay dưới |
| 🎧 **Video không phụ đề** | Bấm biểu tượng Philomath → **Nghe và dịch tab này**: nghe tiếng, chép lời, dịch (thử nghiệm, trễ khoảng 10–12 giây) |
| 💾 **Xem lại miễn phí** | Bản dịch lưu trong máy bạn, mở lại video không tốn tiền dịch lần hai |

## Cài đặt (khoảng 3 phút)

1. Tải mã nguồn: bấm **Code → Download ZIP** rồi giải nén. Hoặc `git clone` repo này.
2. Mở `chrome://extensions` (Edge: `edge://extensions`). Bật **Developer mode** (Chế độ nhà phát triển), bấm **Load unpacked** (Tải tiện ích đã giải nén) rồi chọn thư mục **`extension`**.
3. Trang Cài đặt của Philomath tự mở. Chọn nhà cung cấp AI, dán key, bấm **Kiểm key và tải danh sách model**, rồi **Lưu cài đặt**.
   - **Kyma** (khuyên dùng): một key gọi được hơn 100 model (Gemini, GPT, Claude, DeepSeek…), trả theo mức dùng. [Đăng ký Kyma](https://kymaapi.com/r/NAMLAN). Nên đặt giới hạn chi tiêu trên Kyma.
   - **Google Gemini**: key miễn phí ở [Google AI Studio](https://aistudio.google.com/apikey), có giới hạn số lần gọi mỗi phút, mỗi ngày. Lồng tiếng giọng Kyma và "Nghe và dịch" vẫn cần key Kyma.
4. Mở một video YouTube tiếng Anh có phụ đề (CC), bấm nút **VI** ở góc dưới bên phải trình phát.
5. Muốn hỏi đáp và ghi chú: bấm biểu tượng Philomath trên thanh công cụ, chọn **Mở khung học**.

### Phím tắt

**Ở mọi trang** (đổi phím ở `chrome://extensions/shortcuts`, Edge: `edge://extensions/shortcuts`):

| Phím | Việc |
|---|---|
| `Alt+V` | YouTube: bật/tắt phụ đề Việt. Bài viết: dịch trang, bấm lại để ẩn/hiện bản dịch |
| `Alt+M` | Đổi song ngữ / chỉ tiếng Việt |
| `Alt+P` | Mở khung học (lời thoại, hỏi đáp, ghi chú) |
| `Alt+W` | Dịch đoạn chữ đang bôi đen (mọi trang) |
| tự đặt | Nghe lại câu (YouTube), Mở Cài đặt, Nghe và dịch tab: có sẵn lệnh, chưa gán phím |

**Trên YouTube khi đang bật VI** (theo cách các công cụ học ngoại ngữ hay dùng; chỉ dùng phím YouTube không dùng, không chạy khi đang gõ chữ, tắt được trong Cài đặt):

| Phím | Việc |
|---|---|
| `A` / `D` | Câu trước / câu sau |
| `S` | Nghe lại câu đang nói |
| `Q` | Tự dừng cuối mỗi câu (bật/tắt). Dừng rồi thì `S` nghe lại, `K` nghe tiếp |
| `R` | Lặp mãi câu đang nói (bật/tắt) |
| `E` | Ẩn/hiện bản Việt: tự nghe và đọc tiếng Anh trước rồi mới xem bản dịch |
| `[` / `]` | Chữ phụ đề nhỏ / to |
| `X` | Chép câu đang nói (Anh + Việt) |
| `G` | Lưu câu đang nói vào ghi chú |
| `H` | Hiện bảng phím tắt |

Phím tắt ghi ngay trên giao diện: cạnh từng nút trong bảng chọn của biểu tượng Philomath, trên thanh dịch bài viết, chú thích nút VI và mục **Phím tắt** trong Cài đặt. Nếu một phím `Alt+…` trùng với tiện ích khác thì trình duyệt để trống, bạn tự chọn phím khác ở trang đổi phím.

**Hướng dẫn có hình ngay trong tiện ích:** bấm biểu tượng Philomath → **Hướng dẫn**.

> **Muốn lồng tiếng miễn phí, hãy dùng Microsoft Edge.** Edge có sẵn giọng tiếng Việt tự nhiên (HoaiMy, NamMinh). Chrome thường không có giọng Việt, khi đó Philomath dùng giọng của Kyma (tốn phí). Lồng tiếng đang hoàn thiện: giọng trình duyệt có thể đọc chưa đủ câu, giọng Kyma có lúc không phát.

## Chi phí

Bạn trả thẳng cho Kyma theo mức dùng, hoặc dùng key Google Gemini (có gói miễn phí, tùy tài khoản Google). Philomath không thu gì và không có máy chủ riêng.

| Việc | `gemini-3.7-flash` (mặc định) | `gemini-3.5-flash-lite` (tiết kiệm) | Key Google Gemini |
|---|---|---|---|
| Dịch 1 giờ video | khoảng 0,36 USD | khoảng 0,12 USD | 0 USD (gói miễn phí, tùy tài khoản) |
| Xem lại video đã dịch | 0 USD | 0 USD | 0 USD |

Đo trên một video phỏng vấn 55 phút, 27/11/2026. Dịch một bài viết dài khoảng 110 đoạn bằng `gemini-3.7-flash` tốn khoảng 0,19 USD (đo 28/11/2026). Kyma đang giảm 50% giá `gemini-3.7-flash` tới 31/12/2026; từ 01/01/2027 khoảng 0,7 USD mỗi giờ video.

Chấm 10 câu khó của cùng video (27/11/2026):

| Model | Câu đúng ý | Phí so với mặc định |
|---|---|---|
| `gemini-3.7-flash` (mặc định) | 10/10, câu tự nhiên nhất, xưng hô nhất quán | 1× |
| `gemini-3.5-flash-lite` (tiết kiệm) | 9/10; xưng hô đôi khi lẫn; bài viết dài đôi khi trả bản mất dấu (Philomath tự dịch lại đoạn đó) | ~0,25× |
| `gemini-3-flash` | 10/10 | ~1,7× |
| `gpt-oss-120b` | 7/10 | ~0,2× |

Trong Cài đặt còn có nút tải toàn bộ danh sách model của nhà cung cấp (DeepSeek, GPT, Claude…). Model chọn bị lỗi thì Philomath tự dùng model dự phòng (`gemini-3.5-flash-lite`; nếu đang dùng chính model đó thì `gemini-3.7-flash`) để vẫn dịch được.

## Riêng tư

- Key, bản dịch và ghi chú chỉ nằm trong máy bạn (`chrome.storage.local`).
- Lời thoại chỉ được gửi tới nhà cung cấp AI bạn chọn (Kyma hoặc Google) để dịch. Không có máy chủ trung gian, không thu thập dữ liệu.
- Philomath chỉ đọc phụ đề mà trình phát YouTube đã tải cho chính bạn. Không tải video. Nút "Xuất phụ đề" để bạn tự học lại; đừng chia sẻ lại phụ đề của video có bản quyền.

## Cách hoạt động (cho người muốn sửa code)

- **`extension/src/yt-main.js`:** chạy trong trang YouTube, bắt gói phụ đề trình phát tự tải (`/api/timedtext`).
- **`extension/src/lib/core.js`:** gom mẩu phụ đề thành câu dễ đọc, hàng đợi dịch đi trước chỗ đang xem, câu lệnh cho model. Không phụ thuộc trình duyệt, có bộ kiểm.
- **`extension/src/sw.js`:** service worker, nơi duy nhất gọi API AI (Kyma hoặc Google Gemini). Lưu tiến độ sau mỗi lô để không dịch lại.
- **`extension/src/yt-content.js`:** nút VI, lớp phụ đề khớp từng khung hình, lồng tiếng, nhật ký độ trễ.
- **`extension/src/sidepanel.*`:** khung học: lời thoại, hỏi đáp, ghi chú.
- **`extension/src/page.js`:** dịch bài viết song ngữ.
- **`extension/src/guide.html`:** trang hướng dẫn có hình; ảnh ở `extension/guide/`, chụp lại bằng `python tests/guide_shots.py <thư mục tạm>`.

Chạy bộ kiểm:

```bash
node --test tests/core.test.js                          # logic lõi
python tests/make_fixture.py <video.mp4> <thư mục>      # dựng dữ liệu kiểm từ một video của bạn
python tests/e2e.py <thư mục>                           # kiểm đầu-cuối trong Chromium, Kyma giả, không tốn tiền
python tests/e2e_listen.py <thư mục>                    # kiểm chế độ nghe tab
```

JavaScript thuần, không cần bước build. Góp ý và PR đều được chào đón.

## Giới hạn hiện tại

- Nguồn: tiếng Anh. Đích: tiếng Việt.
- Phụ đề khớp từng câu mới có trên YouTube. Video không có phụ đề (Facebook, trang khác) dùng **Nghe và dịch tab này**: đang thử nghiệm, phụ đề trễ khoảng 10–12 giây so với tiếng (đo 27/11/2026).
- YouTube có thể đổi cách tải phụ đề bất cứ lúc nào. Nếu nút VI báo không lấy được phụ đề, hãy bật CC rồi bấm lại, hoặc mở issue.

## Giấy phép

[MIT](LICENSE)
