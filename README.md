# Zoltrak Voice

Giọng đọc tiếng Việt chạy ngay trên máy của bạn: một trang để thử giọng, một API cùng định dạng với OpenAI, và 25 giọng đọc. Engine là [VieNeu-TTS](https://github.com/pnnbao97/VieNeu-TTS) v3 Turbo chạy CPU (ONNX Runtime), không cần GPU, không cần internet sau lần tải model đầu tiên.

- **Server:** Rust (axum) làm proxy chỉ mở đúng các route cần thiết, stream âm thanh và phục vụ trang web.
- **Web:** Astro, một trang tĩnh: thử giọng với stream PCM, tài liệu API và danh sách giọng.

## Chạy bằng Docker

```sh
docker compose up -d --build
```

Mở http://localhost:8020. Lần đầu VieNeu tải model (khoảng 1 GB) vào volume `vieneu_home`, mất chừng 30 giây đến vài phút.

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `PORT` | `8020` | Cổng mở ra ngoài |
| `VIENEU_MAX_STREAMS` | `3` | Số luồng đọc cùng lúc; thêm chừng ấy request được xếp hàng (tối đa 10 giây), sau đó trả 429 |

## Chạy trực tiếp (không Docker)

Cần Rust, Node 22+ và một bản VieNeu-TTS đã cài (`pip install -e .` trong repo của nó). Tạo script khởi động engine, ví dụ `~/Projects/VieNeu-TTS/run-api.sh`:

```sh
#!/bin/sh
cd "$(dirname "$0")" || exit 1
export VIENEU_MAX_STREAMS=4 PORT=8010
exec ./.venv/bin/python -m apps.openai_speech
```

Rồi chạy `./run.sh`. Server tự bật engine (hoặc dùng engine đang chạy sẵn ở `VIENEU_URL`) và tự bật lại nếu engine chết. Đổi đường dẫn script bằng `VIENEU_CMD`.

## Dùng API

```sh
curl http://localhost:8020/v1/audio/speech \
  -H "Content-Type: application/json" \
  -d '{"model":"vieneu-v3-turbo","input":"Xin chào","voice":"Ngọc Huyền"}' \
  -o xin-chao.wav
```

Thư viện `openai` (JS, Python) dùng được ngay với `base_url` là `http://<máy>:8020/v1`. Tham số, ví dụ streaming và mã lỗi có trong mục API của trang web.

| Route | |
|---|---|
| `POST /v1/audio/speech` | Đọc chữ thành giọng, WAV hoặc PCM 16-bit mono 48 kHz, stream |
| `GET /v1/voices` | Danh sách giọng |
| `GET /v1/models` | Thông tin model |
| `GET /health` | Trạng thái engine, số luồng đang đọc và đang chờ |

## Bảo mật

API không có mật khẩu, nên chỉ chạy trong mạng tin cậy. Proxy chỉ mở 4 route trên; mọi đường dẫn khác dưới `/v1`, kể cả thêm giọng mới (clone giọng), đều trả 404. Trong Docker, cổng của engine VieNeu không được mở ra ngoài.

## Hiệu năng đo được (MacBook M2 Pro, CPU)

RTF là thời gian tạo chia cho độ dài âm thanh; dưới 1 nghĩa là nghe trực tiếp không bị giật.

| | 1 luồng | 3 luồng | 4 luồng |
|---|---|---|---|
| Chạy trực tiếp | 0.23 | 0.67 | 0.91 |
| Docker (OrbStack) | 0.27 | 0.91 | 1.22 |

Vì vậy chạy trực tiếp để 4 luồng, Docker để 3. Trong Docker, compose đặt `OPENBLAS_NUM_THREADS=1`: không có dòng này numpy (OpenBLAS) chia mỗi phép nhân ma trận nhỏ ra mọi nhân CPU của máy ảo và RTF lên 1.13 ngay cả với một luồng.
