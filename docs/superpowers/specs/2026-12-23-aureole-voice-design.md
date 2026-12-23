# Aureole Voice: thiết kế

Ngày: 2026-12-23 · Trạng thái: chờ duyệt

## Mục đích

Bạn đã chạy VieNeu-TTS v3 Turbo (đọc tiếng Việt) trên Mac M2 Pro và khóa ở 4 luồng đồng thời. Giờ bạn cần ba thứ:

1. **Một trang web để thử giọng**: gõ chữ, chọn giọng, nghe ngay.
2. **Một API giọng nói** để app khác gọi vào.
3. **Hướng dẫn dùng API** nằm ngay trên trang đó.

Trang này đơn giản nên phải **thật đẹp**, theo đúng phong cách của Aureole (app xem phim của bạn, repo `thewind121212/aureole`). Mở ra phải trông như một phần của Aureole.

## Mục tiêu

- Một trang Astro duy nhất gồm khu thử giọng, hướng dẫn API và danh sách giọng.
- Một server Rust duy nhất, chạy một lệnh, lắng nghe một cổng. Nó phục vụ cả trang lẫn API.
- API theo định dạng OpenAI (`POST /v1/audio/speech`) để thư viện OpenAI gọi được ngay.
- Âm thanh phát trực tiếp: tiếng đầu tiên ra sau khoảng 0,2 s, không phải chờ đọc xong cả câu.

## Không làm (lần này)

- Nhái giọng hoặc thêm giọng qua API (`POST /v1/voices`). Chức năng này bị chặn có chủ đích.
- Đăng nhập, API key, HTTPS.
- Chạy như service tự bật khi khởi động máy (launchd).
- Tích hợp vào Aureole, CORS cho origin khác.
- Thay Python bằng ONNX chạy thẳng trong Rust.

## Coi là thất bại nếu

- Trang trông như template chung chung, không giống Aureole.
- Người trong mạng LAN dùng được API để nhái giọng người khác.
- Python chết mà server Rust không báo gì hoặc không tự bật lại.
- Bấm nghe mà phải chờ đọc xong cả câu mới ra tiếng.

## Ràng buộc đã biết

- **Năng lực máy đã đo** (bench ngày 2026-12-23, CPU-only, ONNX fp32): 1 luồng RTF 0.23; 4 luồng RTF tệ nhất 0.91; 6 luồng 1.40, tức bị giật. Tổng năng lực khoảng 4,4 s âm thanh mỗi giây.
- **VieNeu khóa 4 luồng** qua `~/Projects/VieNeu-TTS/run-api.sh`, nghe ở `127.0.0.1:8010`. Có tối đa 4 request đang chạy, 4 request chờ trong hàng đợi (chờ tối đa 10 s), quá nữa thì trả **429** kèm `Retry-After`.
- **Cổng 8000 đã thuộc web điều khiển quạt.** Server mới dùng **8020**.
- VieNeu trả âm thanh 48 kHz. `response_format` chỉ hỗ trợ `wav` và `pcm` (s16le mono). Tham số `speed` và `instructions` bị bỏ qua (header `X-VieNeu-Ignored`).
- Mạng LAN `10.10.0.0/24`, Mac ở `10.10.0.27`.

## Các cách đã cân nhắc

| Cách | Mô tả | Đánh đổi |
|---|---|---|
| **A (đã chọn)** | Rust là server duy nhất: phục vụ trang Astro tĩnh và chuyển tiếp API định dạng OpenAI sang VieNeu, đồng thời tự quản lý tiến trình Python. | Bên dưới vẫn là Python. Đổi lại thư viện OpenAI gọi được ngay, và Aureole hay ESP32 sau này cũng dùng được. |
| B | Như A nhưng API tự đặt (`POST /api/speak {text, voice}`). | Tài liệu gọn hơn, nhưng thư viện OpenAI không gọi thẳng được. |
| C (loại) | Rust tự chạy model bằng ONNX, bỏ Python. | Phải viết lại bộ chuyển chữ tiếng Việt sang âm và bộ giải mã âm thanh: mất nhiều tuần, dễ đọc sai dấu. |

Bạn chọn **A**.

## Thiết kế

### Kiến trúc

```
Trình duyệt / app trong LAN
        │  http://10.10.0.27:8020
        ▼
┌─────────────────────────────┐
│ aureole-voice (Rust)        │
│  • /            → web/dist  │  trang Astro build tĩnh
│  • /v1/*, /health → proxy   │  chỉ các route cho phép
│  • quản lý tiến trình con   │
└──────────────┬──────────────┘
               │ http://127.0.0.1:8010 (chỉ loopback)
               ▼
      VieNeu openai_speech (Python, run-api.sh, 4 luồng)
```

### API mà Rust mở ra (danh sách cho phép)

| Method | Đường dẫn | Hành vi |
|---|---|---|
| POST | `/v1/audio/speech` | Chuyển tiếp nguyên body JSON. Truyền **từng chunk** trả về (không gom vào bộ nhớ). Giữ nguyên status code và các header `Content-Type`, `X-Request-Id`, `X-Sample-Rate`, `X-VieNeu-Ignored`, `Retry-After`. |
| GET | `/v1/voices` | Chuyển tiếp. |
| GET | `/v1/models` | Chuyển tiếp. |
| GET | `/health` | Trả JSON của VieNeu, thêm trường `"proxy"`: `"ready"`, `"starting"` hoặc `"down"`. Khi Python chưa sẵn sàng thì trả 503 kèm `"proxy":"starting"`. |

Các route khác (kể cả `POST /v1/voices`) trả **404**. Body request giới hạn **64 KB**. VieNeu tự kiểm tra độ dài chữ (tối đa 20 000 ký tự) và tên giọng. Khi không kết nối được Python, Rust trả **503** JSON `{"error": "..."}`, không để trang bị treo.

Server nghe ở `0.0.0.0:8020`, không cần key. Lý do an toàn: chỉ mở đọc chữ và xem danh sách giọng.

### Quản lý VieNeu

- Lúc khởi động, Rust chạy `~/Projects/VieNeu-TTS/run-api.sh` (đường dẫn đặt được bằng biến môi trường) làm tiến trình con.
- Kiểm tra `GET 127.0.0.1:8010/health` để biết khi nào sẵn sàng; nạp model mất khoảng 5–40 s.
- Nếu tiến trình con thoát thì bật lại, thời gian chờ tăng dần từ 1 s lên tối đa 30 s, và ghi log mỗi lần bật lại.
- Khi Rust tắt (Ctrl-C hoặc SIGTERM) thì tắt luôn tiến trình con, không để Python mồ côi giữ cổng 8010.
- Nếu cổng 8010 đã có VieNeu chạy sẵn khi khởi động thì dùng luôn, không bật thêm.

### Trang web (Astro, build tĩnh)

Phác thảo:

```
┌──────────────────────────────────────────────────────────────┐
│ ◉ AUREOLE · VOICE          Thử giọng   API   Giọng   ● ● ● ○ │ ← 4 chấm = 4 luồng
├──────────────────────────────────────────────────────────────┤
│ VOICE LAB                               (eyebrow cyan)       │
│ Giọng Việt, ngay trên máy bạn          (Outfit, lớn)         │
│ ─────────── (gạch gradient tím→cyan)                         │
│ ┌──────────────────────────────────────┐  ┌───────────────┐ │
│ │ Gõ câu muốn đọc…                     │  │ GIỌNG         │ │
│ │                              128/2000│  │ [Bắc][Trung][Nam]│
│ └──────────────────────────────────────┘  │ ⭐ Ngọc Huyền ♀│ │
│ [Câu mẫu: Chào buổi sáng] [Tin tức] [Kể chuyện]│ Thùy Dung ♀ │ │
│ [▶ Đọc]  [■ Dừng]  [⤓ Tải WAV]           │ Quang Sơn ♂   │ │
│ ▁▃▅▇▅▃▁▃▅ sóng âm (gradient)              └───────────────┘ │
│ Tiếng đầu 0.21s · RTF 0.23 · 7.0s âm thanh                   │
├──────────────────────────────────────────────────────────────┤
│ API                                                           │
│ POST /v1/audio/speech  · tham số · [curl][JS][Python] + Copy │
│ Streaming · Lỗi (400/429/503) · Giới hạn 4 luồng             │
├──────────────────────────────────────────────────────────────┤
│ GIỌNG · 25 giọng: bảng theo miền/giới tính, bấm để nghe thử  │
└──────────────────────────────────────────────────────────────┘
```

**Khu thử giọng**
- Ô nhập chữ có đếm ký tự (giới hạn ở giao diện 2000 ký tự, để thử nhanh).
- Vài câu mẫu bấm vào là điền sẵn.
- Chọn giọng lấy từ `GET /v1/voices`, nhóm theo miền và giới tính. Giọng có ⭐ xếp trước, mặc định là Ngọc Huyền.
- Nút **Đọc**: `fetch` với `response_format: "pcm"`, đọc stream rồi phát dần bằng Web Audio API ở 48 kHz. Các chunk được giữ lại để **Tải WAV** tự dựng file ngay trong trình duyệt, không gọi thêm request.
- Nút **Dừng**: huỷ `fetch` (AbortController), khi đó VieNeu giải phóng luồng.
- Hiển thị số đo thật: thời gian đến tiếng đầu tiên, RTF, độ dài âm thanh. Có hình sóng âm hoặc mức âm lượng vẽ bằng màu gradient của Aureole.
- Khi bị 429 thì báo nhẹ nhàng, ví dụ "Đang bận 4/4 luồng, thử lại sau N giây", và dùng `Retry-After` để đếm ngược.

**Chỉ báo năng lực**
- Góc phải header có 4 chấm, tương ứng 4 luồng: tím là đang chạy, viền là trống. Số request đang chờ hiện bên cạnh.
- Lấy dữ liệu bằng cách gọi `/health` mỗi 2 s, chỉ khi tab đang mở.

**Hướng dẫn API**
- Thẻ cho từng endpoint, kèm bảng tham số: `input`, `voice`, `response_format` (wav/pcm), `stream_format` (audio/sse), `sample_rate`, `temperature`, `top_k`, `top_p`, `repetition_penalty`, `max_chars`.
- Tab ví dụ: `curl`, JavaScript (thư viện `openai`, `baseURL` trỏ về server này), Python (thư viện `openai`), và `fetch` streaming PCM. Mỗi tab có nút Copy.
- Ví dụ dùng địa chỉ thật `http://10.10.0.27:8020`.
- Mục lỗi (400 giọng sai, 429 bận kèm `Retry-After`, 503 engine chết) và mục giới hạn (4 luồng, hàng đợi 4, chờ 10 s).
- Tô màu cú pháp bằng Shiki có sẵn trong Astro (`<Code>`), theme tối hợp với nền Aureole.

**Danh sách giọng**
- Bảng đủ 25 giọng (tên, giới tính, miền, phong cách), lấy lúc chạy từ `/v1/voices`.
- Mỗi giọng có nút ▶ đọc một câu mẫu ngắn.

**Phong cách**
- Chép nguyên các giá trị màu, khoảng cách, bo góc, đổ bóng, gradient, thời gian chuyển động và đường cong easing từ `src/styles/abstracts/_tokens.scss` của Aureole thành CSS custom properties.
- Font Outfit cho tiêu đề, Inter cho nội dung (`@fontsource-variable`). Icon Lucide.
- Nút chính màu tím, có glow như nút "Resume". Tiêu đề nhỏ màu cyan viết hoa giãn chữ như "CONTINUE WATCHING". Gạch chân gradient tím→cyan. Thẻ nền `surface` có viền `border`.
- Responsive tới điện thoại. Tôn trọng `prefers-reduced-motion`. Phím Tab đi được mọi nút, có focus ring.

### Vị trí và cách chạy

- Repo mới: `~/Projects/aureole-voice/` gồm `server/` (crate Rust) và `web/` (Astro).
- Chạy bằng một lệnh, ví dụ `./run.sh`: build `web/` nếu chưa có `dist/`, rồi `cargo run --release`. Mở `http://localhost:8020` hoặc `http://10.10.0.27:8020`.
- Biến môi trường (đều có mặc định): `PORT` (8020), `VIENEU_URL` (`http://127.0.0.1:8010`), `VIENEU_CMD` (đường dẫn `run-api.sh`), `WEB_DIR` (`web/dist`).

### Kiểm tra

- Rust: một file test, dựng VieNeu giả bằng một axum server nhỏ, rồi kiểm tra:
  - `POST /v1/voices` trả 404;
  - `POST /v1/audio/speech` chuyển tiếp nguyên status, body và header (kể cả 429 kèm `Retry-After`);
  - khi VieNeu không kết nối được thì trả 503.
- Web: `astro check` và `astro build` không lỗi.
- Thử thật trên máy: đọc một câu, nghe ra tiếng sau khoảng 0,2 s. Bắn 9 request cùng lúc: 4 chạy, 4 chờ, cái thứ 9 nhận 429 và trang hiển thị đúng. Gọi bằng thư viện Python `openai` trỏ vào `:8020`.

## Quyết định nhỏ đã chốt (sau review)

- **Miền, giới tính và phong cách của giọng** được tách từ trường `description` của `/v1/voices`. Cả 25 giọng đều theo mẫu `"Nữ · Bắc · Phong cách tự nhiên"`. Không sửa VieNeu.
- **Nếu cổng 8010 đã có VieNeu chạy sẵn:** dùng luôn, và khi Rust tắt thì không tắt nó. Rust chỉ tắt tiến trình con do chính nó bật. Không dùng PID file: nếu đó là bản còn sót từ lần trước thì cứ dùng lại, vô hại.
- **Khi bật `run-api.sh`, Rust phải xoá `PORT` và `HOST` khỏi biến môi trường truyền cho tiến trình con.** Không xoá thì Python nhận `PORT=8020` và tranh cổng với chính Rust.

## Để người làm tự quyết

Tên crate và thư viện cụ thể (gợi ý: axum, tokio, reqwest có stream, tower-http ServeDir), cách chia component trong Astro, chi tiết animation, câu mẫu và nội dung chữ trên trang.
