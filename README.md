# `dsh-live-meeting`

English | [简体中文](README.zh.md)

[![npm](https://img.shields.io/npm/v/dsh-live-meeting)](https://www.npmjs.com/package/dsh-live-meeting)
[![awesome · DSH plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com/p/caoyi1455-cy/dsh-live-meeting/)
[![release](https://img.shields.io/github/v/release/caoyi1455-cy/dsh-live-meeting)](https://github.com/caoyi1455-cy/dsh-live-meeting/releases/tag/v0.1.0)
[![license](https://img.shields.io/github/license/caoyi1455-cy/dsh-live-meeting)](LICENSE)

<p align="center">
  <img src="https://raw.githubusercontent.com/caoyi1455-cy/dsh-live-meeting/main/assets/preview-en.png" width="100%" alt="dsh-live-meeting live meeting notes UI preview (mock demo data)">
</p>

A real-time AI meeting recorder and notes plugin for **DeepSeek Harness** (Desktop & Web) — inspired by modern live meeting assistants, with all transcripts, notes, and optional audio stored **100% locally** on your machine.

- **Zero external runtime dependencies** — prebuilt ESM Host entry + DSH client module bundle; installs cleanly with no native build scripts.
- **No extra subscription required** — directly uses DSH's built-in `ctx.speechToText` (supports **free offline `sensevoice-local`** or low-cost **`deepseek-asr`**) and lets you pick any LLM configured in DeepSeek Harness.
- **Native sidebar panel** — mounts through DSH's official `sidebar.panellist` and `main` slots, adapting automatically to light/dark themes and Chinese/English locales.

## Speech Engines & Cost

| Engine | Runs On | Cost | Best For |
| :--- | :--- | :--- | :--- |
| **`SenseVoiceSmall (INT8)`** (`sensevoice-local`) | **Local CPU (offline)** | **Free ($0)** | Confidential meetings; audio never leaves your machine (~1 GB RAM when loaded) |
| **`DeepSeek ASR`** (`deepseek-asr`) | DeepSeek Cloud (`/v1/tools/asr`) | Standard ~\$0.116/hr (50% promo ~\$0.058/hr; silence is filtered out by VAD) | Public meetings & low-RAM laptops |

> Summaries, Q&A, and final minutes reuse whichever LLM you select in the top bar (defaults to your DSH system chat model). Use a local/internal LLM for zero-cost, fully offline workflows.

## Key Features

- **Live Microphone Transcription**: Adaptive energy-based VAD with a 400ms pre-roll buffer, automatic pause segmentation, live waveform indicator, and continuous background recording while switching sidebar panels.
- **Selectable LLM Model**: Grouped dropdown listing all configured providers and models in `ctx.llm` (defaults to your DSH system chat model).
- **Rolling Live AI Summary**: Periodically summarizes incoming transcript segments into **Overview**, **Key Topics**, **Decisions & Key Facts**, and **Action Items** (with owner and due date).
- **Final Minutes with AI Revision & Undo**: Generate Markdown meeting minutes in one click, revise them with natural-language instructions or quick style presets, edit manually, or undo back to the previous revision.
- **Timestamped Manual Notes**: Jot notes during the meeting with automatic `[MM:SS]` alignment; AI merges your notes into summaries and minutes.
- **In-Meeting Q&A ("Ask Meeting")**: Ask questions grounded strictly in the ongoing transcript and notes, with `[MM:SS]` timestamp citations.
- **Custom Glossary & Auto-Correction**: Local `wrong=right` (or `wrong1|wrong2=right`) terminology rules applied live after ASR or retroactively re-applied to an existing meeting.
- **Exports & Agent Tools**: Download `.md`, `.srt`, or complete 16kHz `.wav` recordings, save Markdown into your workspace, and query past meetings from any chat session via 3 registered Agent tools (`meeting_notes_list`, `meeting_notes_get`, `meeting_notes_search`).

## 1-Minute Quick Start

1. **Prerequisites**: DeepSeek Harness `>= 0.2.2-rc.3` (tested on `0.3.0-rc.3`), DSH voice input bundle enabled (`@deepseek-ai/dsh-experimental-voice-input-bundle`), and at least one chat model configured.
2. **Install**:
   - **Recommended (`dshmarket` or Built-in Plugins UI)**: Open **Plugins → Add plugin** (or **Plugin Market**), enter **`dsh-live-meeting`** (use **`dsh-live-meeting@0.1.0`** if installing within 24 hours of a new npm release), and click **Install**.
   - **Direct CLI via npm (`dsh web`)**:
     ```bash
     dsh plugin --profile web add dsh-live-meeting
     # Within 24h of a fresh release, pin the version explicitly:
     # dsh plugin --profile web add dsh-live-meeting@0.1.0
     ```
   - **Direct CLI via prebuilt GitHub Release tarball** (no build scripts needed):
     ```bash
     dsh plugin --profile web add https://github.com/caoyi1455-cy/dsh-live-meeting/releases/download/v0.1.0/dsh-live-meeting-0.1.0.tgz
     ```
   - **From GitHub source**:
     ```bash
     dsh plugin --profile web add github:caoyi1455-cy/dsh-live-meeting
     ```
3. **Start Recording**: Restart DeepSeek Harness, open **Meeting Notes** in the sidebar, pick `SenseVoiceSmall (INT8)` (free offline) or `DeepSeek ASR`, and click **Start Recording**.

## Local Data Storage

All meetings, manual notes, custom glossary rules, and optional WAV recordings stay on your machine under:

```text
$DSH_HOME/meeting-notes/   # defaults to ~/.dsh/meeting-notes/
├── settings.json
├── meetings/<meeting-id>.json
└── audio/<meeting-id>.pcm
```

## Development

```bash
npm run build   # Builds lib/index.js and lib/client.js (zero dependencies)
npm test        # Runs Node.js native test suite (node --test)
```

## License

[MIT](LICENSE)
