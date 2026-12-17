<p align="center">
  <img width="200" src="https://github.com/kizuna-ai-lab/sokuji/raw/main/src/assets/logo.png" alt="namdv-sokuji Logo">
</p>

<h1 align="center">namdv-sokuji</h1>

<h3 align="center">A personal fork of <a href="https://github.com/kizuna-ai-lab/sokuji">Sokuji (即時)</a> — real-time bilingual meeting translation tuned for VI ↔ JA ↔ EN, BYOK LLM, and WebGPU local AI</h3>

<p align="center">
  <a href="LICENSE" target="_blank">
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
  English | <a href="docs/README.vi.md">Tiếng Việt</a> | <a href="docs/README.ja.md">日本語</a> | <a href="docs/README.zh.md">中文</a>
</p>

---

> **Upstream Attribution & License Notice (AGPL-3.0)**
>
> This repository (`namdv-sokuji`) is a modified fork of **[Sokuji (即時)](https://github.com/kizuna-ai-lab/sokuji)**, originally created and maintained by **[Kizuna AI Lab](https://github.com/kizuna-ai-lab)**.
>
> All core architecture, audio pipelines, desktop/extension runtimes, and original git commit history belong to the Sokuji authors and contributors. This fork preserves the full upstream commit history and remains licensed under the **[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)**.
>
> Looking for the official release, Chrome Web Store / Edge Add-ons listing, or Kizuna AI cloud account support? Please visit the upstream repository: **[kizuna-ai-lab/sokuji](https://github.com/kizuna-ai-lab/sokuji)**.

---

## About This Fork

**"Sokuji" (即時)** means *"instant / real-time"* in Japanese — breaking language barriers in live conversations. `namdv-sokuji` keeps the spirit and local-first architecture of Sokuji while tailoring the workflow for **Vietnamese ↔ Japanese ↔ English** bilingual meetings with Bring-Your-Own-Key (BYOK) LLMs and curated on-device WebGPU models.

### What's Different in `namdv-sokuji`

| Area | Enhancements in this fork |
|---|---|
| **BYOK LLM Translation** | Bring any OpenAI-compatible Chat Completions endpoint (cloud or local/LAN server like Ollama/vLLM) for the translation stage, with sliding context window, rolling summary, **Pass 2 background refinement** with in-place subtitle morph, Chrome on-device draft + Bing fallback, per-row translation source badge, and meta-remark / context-copy guards. |
| **Meeting Glossary Profiles** | Create and switch named meeting glossary profiles directly from the title bar (written form, heard-as variants, preferred translation, and session background) injected selectively into LLM prompts and Soniox context. |
| **Cohere Transcribe 2 (WebGPU)** | On-device **Cohere Transcribe 2 (2.1B)** and **Cohere Transcribe 2 Nano (456M)** running on `onnxruntime-web` WebGPU with clean mode, auto language detection, and runaway repetition / RMS hallucination guards. |
| **Curated Local Model Picker** | Streamlined model list focused on VI ↔ JA ↔ EN meetings: **ASR** (Cohere Transcribe 2 & 2 Nano), **Local Translation** (HY-MT 1.5, Qwen 3.5 0.8B), and **Local TTS** (Supertonic 3, Piper Vivos X low, Mimic3 Vietnamese female). |
| **Japanese Readings & Focus View** | Japanese furigana powered by **Google Mecari WASM**, plus **Focus View** in both the main window and caption mode. |
| **BYOK Live Notes** | Live meeting notes enabled in the browser extension using your own LLM API key, with one-click rich HTML + Markdown copy. |
| **Privacy-First Defaults** | Managed cloud backend and usage analytics disabled by default; API keys stay strictly local on your device. |

---

## How It Works

```mermaid
graph LR
    A["🗣️ You speak<br/>(VI · JA · EN · any)"] --> B["🎙️ namdv-sokuji"]
    B --> C{"Choose pipeline"}
    C -->|"🔑 BYOK Cloud / LLM"| D["OpenAI · Gemini · Soniox<br/>Palabra · Custom LLM API"]
    C -->|"🖥️ Local WebGPU/WASM"| E["On-device AI<br/>Cohere 2 → HY-MT / Qwen → TTS<br/>(fully offline)"]
    D --> F["💬 Subtitles · Notes · Voice"]
    E --> F
    F --> G["💻 Zoom · Teams · Meet<br/>Discord · Any app"]

    style A fill:#4a9eff,stroke:#357abd,color:#fff
    style B fill:#10a37f,stroke:#0d8a6a,color:#fff
    style C fill:#ff9f43,stroke:#e88a2e,color:#fff
    style D fill:#6c5ce7,stroke:#5a4bd1,color:#fff
    style E fill:#00b894,stroke:#009d7e,color:#fff
    style F fill:#fd79a8,stroke:#e56b96,color:#fff
    style G fill:#636e72,stroke:#525c60,color:#fff
```

---

## Install Chrome / Edge Extension (Pre-built)

Download the latest `namdv-sokuji-extension-*.zip` from the **[Releases page](https://github.com/junbjnnn/namdv-sokuji/releases)**:

1. Extract the zip file into a permanent folder (do not delete this folder after loading).
2. Open `chrome://extensions/` (or `edge://extensions/`) and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder.

> When updating to a newer release, extract the new zip **over the same folder** and click **Reload** in `chrome://extensions/` to preserve your settings, Meeting Glossaries, and cached models.

---

## Build & Install from Source

### Prerequisites
- Node.js 22+ and npm

### Clone & Develop

```bash
git clone https://github.com/junbjnnn/namdv-sokuji.git
cd namdv-sokuji
npm install
```

- **Desktop App (Electron):**
  ```bash
  npm run electron:dev        # Development
  npm run build               # Build renderer bundle
  npm run electron:build      # Production desktop build
  ```
- **Browser Extension (Chrome / Edge Manifest V3):**
  ```bash
  npm run extension:build
  ```
  Then open `chrome://extensions/`, enable **Developer mode**, click **Load unpacked**, and select `extension/dist`.

- **Run Unit Tests:**
  ```bash
  npx vitest run
  ```

> For pre-built official binaries or Chrome Web Store / Edge Add-ons packages of upstream Sokuji, visit [kizuna-ai-lab/sokuji Releases](https://github.com/kizuna-ai-lab/sokuji/releases).

---

## Core Capabilities (Inherited from Sokuji)

- **Two-Way Bilingual Translation** — Capture microphone and system/tab audio together, auto-detect spoken language, and display live translated subtitles or voice output.
- **Desktop App & Browser Extension** — Works with Zoom, Google Meet, Microsoft Teams, Discord, Slack, OBS, or any desktop/web audio source.
- **Audio Processing** — Virtual microphone routing, real-time passthrough, AI noise suppression, Silero VAD + Smart Turn detection, and echo cancellation.
- **Multi-Provider Support** — Local Inference (WebGPU/WASM), BYOK LLM API, OpenAI Realtime, Google Gemini Live, Soniox, Palabra.ai, Doubao AST 2.0, and OpenAI-compatible endpoints.
- **30 UI Languages** — Fully localized interface with Simple and Advanced modes.

---

## Privacy

- **Local Inference** processes audio, speech recognition, translation, and TTS **100% on-device**.
- **BYOK Cloud / LLM API** connects **directly** from your device to the provider or local server you configure — no intermediary backend.
- API keys are stored **locally only** and never transmitted to any third party.

---

## Tech Stack

- **Desktop**: [Electron](https://www.electronjs.org) (Windows, macOS, Linux)
- **Extension**: Chrome / Edge Manifest V3
- **UI**: [React](https://react.dev) + TypeScript + [Zustand](https://zustand-demo.pmnd.rs/)
- **Local AI**: [ONNX Runtime Web](https://onnxruntime.ai/) (WebGPU / WASM) · [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) · [Transformers.js](https://github.com/huggingface/transformers.js)
- **Japanese Readings**: [Google Mecari](https://github.com/google/mecari) (WASM)
- **Audio**: Web Audio API · AudioWorklet · WebRTC
- **i18n**: [i18next](https://www.i18next.com/) (30 languages)

---

## License & Attribution

- Licensed under **[AGPL-3.0](LICENSE)** (same license as upstream).
- Original project: **[Sokuji](https://github.com/kizuna-ai-lab/sokuji)** by **[Kizuna AI Lab](https://github.com/kizuna-ai-lab)**.
- Modifications & personal maintenance in this fork by **[junbjnnn](https://github.com/junbjnnn)**.
- For detailed third-party model and library licenses, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Acknowledgments

- **Upstream Project**: [Kizuna AI Lab — Sokuji](https://github.com/kizuna-ai-lab/sokuji) and all Sokuji contributors
- **Cloud APIs**: [OpenAI](https://openai.com), [Google Gemini](https://ai.google.dev), [Soniox](https://soniox.com), [Palabra.ai](https://palabra.ai), [Volcengine](https://www.volcengine.com)
- **ASR**: [Cohere Transcribe](https://cohere.com), [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), [OpenAI Whisper](https://github.com/openai/whisper), [SenseVoice](https://github.com/FunAudioLLM/SenseVoice), [Moonshine](https://github.com/usefulsensors/moonshine), [Voxtral](https://mistral.ai)
- **TTS**: [Supertonic](https://github.com/supertone-inc/supertonic), [Piper](https://github.com/rhasspy/piper), [Piper-Plus](https://github.com/ayutaz/piper-plus), [Mimic 3](https://github.com/MycroftAI/mimic3)
- **Translation**: [Hunyuan-MT](https://huggingface.co/tencent), [Qwen](https://github.com/QwenLM/Qwen), [Opus-MT](https://github.com/Helsinki-NLP/Opus-MT), [TranslateGemma](https://github.com/google-research/translate-gemma)
- **Infra**: [ONNX Runtime](https://github.com/microsoft/onnxruntime), [Transformers.js](https://github.com/huggingface/transformers.js), [Google Mecari](https://github.com/google/mecari), [Electron](https://www.electronjs.org), [React](https://react.dev)
