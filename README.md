# `dsh-live-meeting`

English | [简体中文](README.zh.md)

<p align="center">
  <img src="assets/icon-180.png" width="84" alt="dsh-live-meeting icon">
</p>

A real-time AI meeting recorder and notes plugin for **DeepSeek Harness** (Desktop & Web).

- **Zero external runtime dependencies** — prebuilt ESM Host entry + DSH client module bundle; installs cleanly with no native build scripts.
- **Uses your DSH STT & LLM settings directly** — calls DSH's built-in `ctx.speechToText` (e.g., `deepseek-asr` or local `sensevoice-local`) and lets you pick either your system default chat model (`ctx.agentDefaultModel`) or any model registered in `ctx.llm`.
- **Native sidebar panel** — mounts through DSH's official `sidebar.panellist` and `main` slots, adapting automatically to light/dark themes and Chinese/English locales.

## Features

- **Live Microphone Transcription**: Adaptive energy-based VAD with a 400ms pre-roll buffer, automatic pause segmentation, live waveform indicator, and continuous background recording while switching sidebar panels.
- **Selectable LLM Model**: Defaults to your DSH system chat model (`Follow System Default`), with a top-bar grouped dropdown listing all configured providers and models in `ctx.llm`.
- **Rolling Live AI Summary**: Periodically summarizes incoming transcript segments into **Overview**, **Key Topics**, **Decisions & Key Facts**, and **Action Items** (with owner and due date).
- **Final Minutes with AI Revision & Undo**: Generate Markdown meeting minutes in one click, revise them with natural-language instructions or quick style presets, edit manually, or undo back to the previous revision.
- **Timestamped Manual Notes**: Jot notes during the meeting with automatic `[MM:SS]` alignment; AI merges your notes into summaries and minutes.
- **In-Meeting Q&A ("Ask Meeting")**: Ask questions grounded strictly in the ongoing transcript and notes, with `[MM:SS]` timestamp citations.
- **Custom Glossary & Auto-Correction**: Local `wrong=right` (or `wrong1|wrong2=right`) terminology rules applied live after ASR or retroactively re-applied to an existing meeting.
- **Exports & Agent Tools**: Download `.md`, `.srt`, or complete 16kHz `.wav` recordings, save Markdown into your workspace, and query past meetings from any chat session via 3 registered Agent tools (`meeting_notes_list`, `meeting_notes_get`, `meeting_notes_search`).

## Prerequisites

1. **DeepSeek Harness** (`>= 0.2.2-rc.3`, tested on `0.3.0-rc.3`).
2. **DSH Speech-to-Text enabled** in your profile (e.g., `@deepseek-ai/dsh-experimental-voice-input-bundle`, supporting `deepseek-asr` and local offline `sensevoice-local`).
3. **At least one chat model** configured in DeepSeek Harness settings.

## Installation

### In DeepSeek Harness Desktop / Web UI (Recommended)

Open **Plugins → Add plugin**, enter `dsh-live-meeting`, click **Install**, and restart DeepSeek Harness.

### Via CLI (`dsh web`)

```bash
dsh plugin --profile web add dsh-live-meeting
```

### Via GitHub Release Tarball or Source

```bash
# Prebuilt tarball (no build scripts needed)
dsh plugin --profile web add https://github.com/caoyi1455-cy/dsh-live-meeting/releases/download/v0.1.0/dsh-live-meeting-0.1.0.tgz

# Or directly from GitHub
dsh plugin --profile web add github:caoyi1455-cy/dsh-live-meeting
```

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
