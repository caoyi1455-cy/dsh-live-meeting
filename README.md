# `dsh-live-meeting`

English | [简体中文](README.zh.md)

[![npm](https://img.shields.io/npm/v/dsh-live-meeting)](https://www.npmjs.com/package/dsh-live-meeting)
[![awesome · DSH plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com/p/caoyi1455-cy/dsh-live-meeting/)
[![release](https://img.shields.io/github/v/release/caoyi1455-cy/dsh-live-meeting)](https://github.com/caoyi1455-cy/dsh-live-meeting/releases/tag/v0.3.0)
[![license](https://img.shields.io/github/license/caoyi1455-cy/dsh-live-meeting)](LICENSE)

<p align="center">
  <img src="https://raw.githubusercontent.com/caoyi1455-cy/dsh-live-meeting/main/assets/preview-en.png" width="100%" alt="dsh-live-meeting v0.2.0 live meeting notes and standalone Meeting Assistant UI preview (mock demo data)">
</p>

A real-time AI meeting recorder and Meeting Assistant plugin for **DeepSeek Harness** (Desktop & Web) — transcripts, notes, temporary reference docs, reusable packs, and optional audio are stored **100% locally** on your machine (unless you opt in to a remote Knowledge Base or OCR parser API).

- **Zero external runtime dependencies** — prebuilt ESM Host entry + DSH client module bundle; installs cleanly with no native build scripts.
- **No extra subscription required** — directly uses DSH's built-in `ctx.speechToText` (supports **free offline `sensevoice-local`** or low-cost **`deepseek-asr`**) and lets you pick any LLM configured in DeepSeek Harness.
- **Native sidebar panel** — mounts through DSH's official `sidebar.panellist` and `main` slots, adapting automatically to light/dark themes and Chinese/English locales.

## What's New in v0.3.0

- **Parallel Multi-Remote Knowledge Base Search (Up to 6 APIs)**:
  - Add, remove, enable, and test multiple independent remote KB endpoints — each with its own name, URL, API key (`0600` local storage, strictly masked), auth header, mode, and `Top-K`;
  - Queries all active sources concurrently via `Promise.allSettled` with round-robin interleaved merging and full single-source fault tolerance; automatically migrates legacy single-source configs and tags citations by source name.
- **3-Tier Fallback on KB Miss (Web Search + Any DSH Model)**:
  - Zero latency impact on internal KB hits. When internal KBs miss (including no-citation `"not mentioned"` phrasings), automatically cascades through configured search APIs (Bocha / Tavily / Serper / SearXNG / Custom) → DSH's built-in `web_search` tool (discovered from Cordis-wrapped `layers.global.tools`) → free open APIs, and finally any user-selected **Fallback AI Model** (or pick **AI Model Direct Fallback** for instant broad-knowledge answers);
  - Strict 3-state visual separation: emerald **`A`** (internal docs/KBs), sky-blue **`W`** (web reference with clickable URLs or snippets), and indigo **`AI`** (model general knowledge, never fabricates URLs).
- **Pause / Resume & Continue Current Meeting**:
  - Added **Pause** / **Resume** buttons right inside the recording pill dock; automatically rebuilds the microphone stream if paused across sleep/reload;
  - Completed meetings can now click **Continue Recording** while keeping duration, transcripts, notes, and reference docs intact.
- **Proactive High-Recall Detection & Outdated-Host Guard**:
  - Treats substantive implicit leader statements as queries by default (while filtering mic-check/chatter noise), with an optional `Balanced` mode in Settings;
  - Adds `/bootstrap` capability checks, saved/enabled source counts, and anti-overwrite protection so edits are never silently lost if the host hasn't been restarted.

## What's New in v0.2.0

- **Redesigned Resizable 3-Column Workspace & Standalone Meeting Assistant**:
  - Dedicated center **Meeting Assistant** pane separated cleanly from **Live Transcript** (left) and **Summary & Notes** (right);
  - **Draggable column splitters** with `localStorage` persistence and double-click reset to `30% / 40% / 30%`;
  - Collapsible **History** sidebar (closed by default to maximize workspace width) and unified **newest-on-top** ordering across transcript, notes, Q&A, and Meeting Assistant.
- **Zero-Dependency Local Temp KB & Reusable Packs**:
  - Drag and drop `.docx`, `.xlsx`, `.pptx`, text-layer `.pdf`, `.md`, `.txt`, `.csv`, `.json`, or `.html` (UTF-8 / GB18030 auto-decode);
  - Preserves Word table rows, Excel sheet names & row numbers, and PPT slide numbers; warns on likely scanned PDFs;
  - Save any meeting's reference docs as a named **reusable Document Pack** for recurring meetings.
- **Real-Time Auto-Answered Reference Cards**:
  - Lists every detected question immediately (`0ms` placeholder card), then streams concise 1–3 sentence grounded answers with latency badges and expandable verbatim citations;
  - Explicitly displays **`资料库没有该资料`** when no supporting evidence exists (never fabricates answers).
- **Optional Remote Server Knowledge Base API & Remote OCR Parser API**:
  - Connect any `/v1/kb/search`-compatible (or custom `/search`) remote knowledge base right from the top of **Settings** — works live even with zero local files, with `merge` / `local_first` / `remote_only` policies;
  - Optional remote document parser / OCR endpoint for scanned PDFs. All API keys are saved locally (`0600`) and never echoed in plaintext.
- **Sub-Millisecond Domain Term & Pinyin Accuracy Boost**:
  - Automatically extracts meeting terms from your glossary, meeting title, and uploaded docs;
  - Built-in zero-dep Chinese pinyin mapper (398 ICU-calibrated anchors + polyphone overrides + daily-bigram guard) delivers **sub-ms homophone correction** (`< 0.7ms`) and **dual-channel CJK + pinyin BM25 search** (`< 0.5ms` avg across 120 chunks);
  - Injects hotwords into both compatible ASR providers (with safe fallback) and Meeting Assistant LLM prompts.

## Speech Engines & Cost

| Engine | Runs On | Cost | Best For |
| :--- | :--- | :--- | :--- |
| **`SenseVoiceSmall (INT8)`** (`sensevoice-local`) | **Local CPU (offline)** | **Free ($0)** | Confidential meetings; audio never leaves your machine (~1 GB RAM when loaded) |
| **`DeepSeek ASR`** (`deepseek-asr`) | DeepSeek Cloud (`/v1/tools/asr`) | Standard ~\$0.116/hr (50% promo ~\$0.058/hr; silence is filtered out by VAD) | Public meetings & low-RAM laptops |

> Summaries, Meeting Assistant, Q&A, and final minutes reuse whichever LLM you select in the top bar (defaults to your DSH system chat model). Use a local/internal LLM for zero-cost, fully offline workflows.

## Core Capabilities

- **Live Microphone Transcription**: Adaptive energy-based VAD with 400ms pre-roll buffer, live waveform indicator, and uninterrupted background recording while switching sidebar panels.
- **Selectable LLM Model**: Grouped dropdown listing all configured providers and models in `ctx.llm` (defaults to your DSH system chat model).
- **Rolling Live AI Summary & Final Minutes Revision**: Periodic structured summaries plus one-click Markdown minutes with natural-language AI revision, manual editing, and undo.
- **Timestamped Manual Notes & Ask Meeting**: Aligned `[MM:SS]` notes; **Ask Meeting** searches transcript, notes, local reference docs, and remote KB hits together.
- **Custom Glossary & Exports**: Local `wrong=right` rules, `.md` / `.srt` / `.wav` export, workspace save, and 3 Agent tools (`meeting_notes_list`, `meeting_notes_get`, `meeting_notes_search`).

## 1-Minute Quick Start

1. **Prerequisites**: DeepSeek Harness `>= 0.2.2-rc.3` (tested on `0.3.0-rc.3`), DSH voice input bundle enabled (`@deepseek-ai/dsh-experimental-voice-input-bundle`), and at least one chat model configured.
2. **Install**:
   - **Recommended (prebuilt GitHub Release tarball, no build scripts needed)**:
     ```bash
     dsh plugin --profile web add https://github.com/caoyi1455-cy/dsh-live-meeting/releases/download/v0.3.0/dsh-live-meeting-0.3.0.tgz
     ```
   - **Via npm** (use the GitHub Release tarball above if a fresh release has not yet synced to npm):
     ```bash
     dsh plugin --profile web add dsh-live-meeting
     ```
   - **From GitHub source**:
     ```bash
     dsh plugin --profile web add github:caoyi1455-cy/dsh-live-meeting
     ```
3. **Start Recording**: Restart DeepSeek Harness, open **Meeting Notes** in the sidebar, upload reference docs or connect a remote KB API in the **Meeting Assistant** pane, pick your speech engine, and click **Start Recording**.

## Local Data Storage

All meetings, manual notes, temporary KB indexes, reusable packs, glossary rules, and optional WAV recordings stay on your machine under:

```text
$DSH_HOME/meeting-notes/   # defaults to ~/.dsh/meeting-notes/
├── settings.json          # chmod 0600 when remote API keys are saved
├── meetings/<meeting-id>.json
├── kb/<meeting-id>/index.json
├── packs/<pack-id>.json
└── audio/<meeting-id>.pcm
```

## Development

```bash
npm run build   # Builds lib/index.js and lib/client.js (zero dependencies)
npm test        # Runs Node.js native test suite (node --test)
```

## License

[MIT](LICENSE)
