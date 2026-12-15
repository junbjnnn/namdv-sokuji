<p align="center">
  <img width="200" src="https://github.com/kizuna-ai-lab/sokuji/raw/main/src/assets/logo.png" alt="namdv-sokuji Logo">
</p>

<h1 align="center">namdv-sokuji</h1>

<h3 align="center">Bản fork cá nhân của <a href="https://github.com/kizuna-ai-lab/sokuji">Sokuji (即時)</a> — dịch cuộc họp song ngữ thời gian thực tối ưu cho VI ↔ JA ↔ EN, BYOK LLM và AI cục bộ WebGPU</h3>

<p align="center">
  <a href="../LICENSE" target="_blank">
    <img alt="AGPL-3.0 License" src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg?style=flat-square" />
  </a>
  <a href="https://github.com/junbjnnn/namdv-sokuji/actions/workflows/build.yml" target="_blank">
    <img alt="Build and Release" src="https://github.com/junbjnnn/namdv-sokuji/actions/workflows/build.yml/badge.svg" />
  </a>
  <a href="https://github.com/kizuna-ai-lab/sokuji" target="_blank">
    <img alt="Upstream: kizuna-ai-lab/sokuji" src="https://img.shields.io/badge/upstream-kizuna--ai--lab%2Fsokuji-purple.svg?style=flat-square" />
  </a>
  <img alt="Platforms" src="https://img.shields.io/badge/Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Chrome%20%7C%20Edge-grey?style=flat-square" />
</p>

<p align="center">
  <a href="../README.md">English</a> | Tiếng Việt | <a href="README.ja.md">日本語</a> | <a href="README.zh.md">中文</a>
</p>

---

> **Ghi công dự án gốc & Thông báo giấy phép (AGPL-3.0)**
>
> Kho lưu trữ này (`namdv-sokuji`) là bản fork có chỉnh sửa từ **[Sokuji (即時)](https://github.com/kizuna-ai-lab/sokuji)** do **[Kizuna AI Lab](https://github.com/kizuna-ai-lab)** sáng tạo và phát triển.
>
> Toàn bộ kiến trúc lõi, pipeline xử lý âm thanh, runtime Desktop/Extension và lịch sử commit gốc thuộc về tác giả và cộng đồng Sokuji. Bản fork này giữ nguyên toàn bộ lịch sử commit từ upstream và tiếp tục tuân thủ giấy phép **[GNU Affero General Public License v3.0 (AGPL-3.0)](../LICENSE)**.
>
> Nếu bạn muốn dùng bản phát hành chính thức, cài từ Chrome Web Store / Edge Add-ons hoặc dùng tài khoản Kizuna AI, vui lòng truy cập kho gốc: **[kizuna-ai-lab/sokuji](https://github.com/kizuna-ai-lab/sokuji)**.

---

## Về bản fork này

**"Sokuji" (即時)** trong tiếng Nhật nghĩa là *"tức thì / thời gian thực"* — phá vỡ rào cản ngôn ngữ trong các cuộc trò chuyện trực tiếp. `namdv-sokuji` giữ trọn tinh thần và kiến trúc ưu tiên xử lý cục bộ của Sokuji, đồng thời tuỳ biến sâu cho các cuộc họp song ngữ **Việt ↔ Nhật ↔ Anh** với LLM tự mang API key (BYOK) và bộ mô hình WebGPU tinh gọn.

### Các nâng cấp nổi bật trong `namdv-sokuji`

| Hạng mục | Điểm khác biệt trong bản fork |
|---|---|
| **Dịch bằng LLM API (BYOK)** | Dùng bất kỳ endpoint tương thích OpenAI Chat Completions nào (cloud hoặc server nội bộ/LAN như Ollama/vLLM) cho bước dịch, kèm cửa sổ ngữ cảnh trượt, tóm tắt lũy tiến, **Pass 2 tinh chỉnh nền** (morph trực tiếp trên phụ đề), bản nháp nhanh bằng Chrome on-device + dự phòng Bing, nhãn nguồn dịch cho từng dòng và bộ lọc chống meta-remark / copy ngữ cảnh. |
| **Hồ sơ từ vựng cuộc họp (Meeting Glossaries)** | Tạo và chuyển đổi nhanh nhiều hồ sơ thuật ngữ ngay trên thanh tiêu đề (từ chuẩn, cách nghe nhầm, bản dịch ưu tiên và bối cảnh cuộc họp), tự động chèn chọn lọc vào prompt LLM và context của Soniox. |
| **Cohere Transcribe 2 (WebGPU)** | Tích hợp **Cohere Transcribe 2 (2.1B)** và **Cohere Transcribe 2 Nano (456M)** chạy trực tiếp bằng `onnxruntime-web` WebGPU, hỗ trợ chế độ sạch (clean mode), tự động nhận diện ngôn ngữ và bộ chặn lặp token / ảo giác RMS. |
| **Danh mục mô hình cục bộ tinh gọn** | Đơn giản hoá danh sách mô hình tối ưu cho VI ↔ JA ↔ EN: **Nhận dạng (ASR)** (Cohere Transcribe 2 & 2 Nano), **Dịch cục bộ** (HY-MT 1.5, Qwen 3.5 0.8B), và **Giọng nói (TTS)** (Supertonic 3, Piper Vivos X low, Mimic3 Vietnamese female). |
| **Furigana Google Mecari WASM & Focus View** | Tạo phiên âm Furigana tiếng Nhật chính xác bằng **Google Mecari WASM**, bổ sung **Focus View** ở cả cửa sổ chính lẫn chế độ phụ đề. |
| **Live Notes dùng BYOK LLM** | Hỗ trợ ghi chú cuộc họp tự động ngay trên extension trình duyệt bằng API key LLM của bạn, sao chép 1 chạm giữ định dạng HTML + Markdown. |
| **Mặc định ưu tiên quyền riêng tư** | Tắt sẵn backend cloud quản lý tập trung và telemetry/analytics; API key chỉ lưu cục bộ trên máy bạn. |

---

## Cách hoạt động

```mermaid
graph LR
    A["🗣️ Bạn nói<br/>(VI · JA · EN · khác)"] --> B["🎙️ namdv-sokuji"]
    B --> C{"Chọn pipeline"}
    C -->|"🔑 BYOK Cloud / LLM"| D["OpenAI · Gemini · Soniox<br/>Palabra · LLM API tự chọn"]
    C -->|"🖥️ Local WebGPU/WASM"| E["AI trên thiết bị<br/>Cohere 2 → HY-MT / Qwen → TTS<br/>(offline hoàn toàn)"]
    D --> F["💬 Phụ đề · Ghi chú · Giọng nói"]
    E --> F
    F --> G["💻 Zoom · Teams · Meet<br/>Discord · Mọi ứng dụng"]

    style A fill:#4a9eff,stroke:#357abd,color:#fff
    style B fill:#10a37f,stroke:#0d8a6a,color:#fff
    style C fill:#ff9f43,stroke:#e88a2e,color:#fff
    style D fill:#6c5ce7,stroke:#5a4bd1,color:#fff
    style E fill:#00b894,stroke:#009d7e,color:#fff
    style F fill:#fd79a8,stroke:#e56b96,color:#fff
    style G fill:#636e72,stroke:#525c60,color:#fff
```

---

## Build & Cài đặt từ mã nguồn

### Yêu cầu
- Node.js 22+ và npm

### Clone & Chạy

```bash
git clone https://github.com/junbjnnn/namdv-sokuji.git
cd namdv-sokuji
npm install
```

- **Ứng dụng Desktop (Electron):**
  ```bash
  npm run electron:dev        # Phát triển
  npm run build               # Build giao diện
  npm run electron:build      # Đóng gói bản Desktop
  ```
- **Tiện ích trình duyệt (Chrome / Edge Manifest V3):**
  ```bash
  npm run extension:build
  ```
  Sau đó mở `chrome://extensions/`, bật **Developer mode**, chọn **Load unpacked** và trỏ tới thư mục `extension/dist`.

- **Chạy Unit Tests:**
  ```bash
  npx vitest run
  ```

> Để tải bản cài đặt chính thức hoặc cài tiện ích từ Chrome Web Store / Edge Add-ons của Sokuji gốc, vui lòng xem [kizuna-ai-lab/sokuji Releases](https://github.com/kizuna-ai-lab/sokuji/releases).

---

## Tính năng cốt lõi (Kế thừa từ Sokuji)

- **Dịch song ngữ hai chiều** — Thu đồng thời micro và âm thanh hệ thống/tab họp, tự động nhận diện ngôn ngữ đang nói và hiển thị phụ đề hoặc phát giọng dịch theo thời gian thực.
- **Desktop App & Browser Extension** — Tương thích Zoom, Google Meet, Microsoft Teams, Discord, Slack, OBS và mọi nguồn âm thanh khác.
- **Xử lý âm thanh chuyên sâu** — Micro ảo, passthrough thời gian thực, khử nhiễu AI, Silero VAD + Smart Turn và khử tiếng vọng.
- **Đa nhà cung cấp** — Local Inference (WebGPU/WASM), BYOK LLM API, OpenAI Realtime, Google Gemini Live, Soniox, Palabra.ai, Doubao AST 2.0 và endpoint tương thích OpenAI.
- **30 ngôn ngữ giao diện** — Hỗ trợ đầy đủ cả chế độ Simple và Advanced.

---

## Quyền riêng tư

- **Local Inference** xử lý âm thanh, nhận dạng giọng nói, dịch và tổng hợp giọng nói **100% trên thiết bị**.
- **BYOK Cloud / LLM API** kết nối **trực tiếp** từ máy bạn tới nhà cung cấp hoặc server nội bộ bạn cấu hình — không qua máy chủ trung gian.
- API key **chỉ lưu cục bộ**, không bao giờ gửi ra bên ngoài cho bên thứ ba.

---

## Giấy phép & Ghi công

- Giấy phép: **[AGPL-3.0](../LICENSE)** (giữ nguyên theo dự án gốc).
- Dự án gốc: **[Sokuji](https://github.com/kizuna-ai-lab/sokuji)** bởi **[Kizuna AI Lab](https://github.com/kizuna-ai-lab)**.
- Các chỉnh sửa và duy trì bản fork này bởi **[junbjnnn](https://github.com/junbjnnn)**.
- Chi tiết giấy phép của các mô hình và thư viện bên thứ ba xem tại [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
