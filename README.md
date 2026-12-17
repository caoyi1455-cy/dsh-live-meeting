# `dsh-meeting-notes`

English | [简体中文](README.zh.md)

A real-time AI meeting recorder and notes plugin for **DeepSeek Harness** (Desktop & Web), inspired by modern live meeting assistants.

- **Zero external runtime dependencies** — builds into lightweight ESM + DSH client module bundles directly using Node.js.
- **Follows your DSH settings automatically** — uses your configured DSH speech-to-text provider (`ctx.speechToText`, e.g., DeepSeek ASR or local SenseVoice) and your system default chat model (`ctx.agentDefaultModel` + `ctx.llm`), with no hardcoded model routes or private endpoints.
- **Works across Desktop and Web profiles** — mounts natively into the DeepSeek Harness sidebar (`sidebar.panellist`) and main workspace (`main`), automatically adapting to light/dark themes and Chinese/English UI locales.

## Features

- **Live Microphone Transcription**: Adaptive energy-based VAD with 400ms pre-roll buffer (no clipped word starts), automatic pause segmentation, live waveform indicator, and uninterrupted background recording even when switching sidebar panels.
- **Rolling Live AI Summary**: Periodically summarizes incoming transcript segments using your DSH default chat model into **Overview**, **Key Topics**, **Decisions & Key Facts**, and **Action Items** (with owner & due date).
- **Timestamped Manual Notes**: Jot notes during the meeting with automatic `[MM:SS]` alignment to the transcript; AI merges your manual notes into both summaries and final minutes.
- **In-Meeting Q&A ("Ask Meeting")**: Ask questions mid-meeting (e.g., *"What was decided in the last 5 minutes?"*, *"List all action items"*) grounded strictly in the current transcript and notes, with timestamp citations.
- **One-Click Final Minutes & Exports**: Generate publication-ready Markdown minutes after the meeting, export as `.md`, `.srt` subtitles, or complete 16kHz `.wav` audio, or save directly into your active workspace.
- **Custom Glossary & Auto-Correction**: Define local `wrong=right` (or `wrong1|wrong2=right`) terminology rules to fix domain-specific ASR typos in real time or retroactively re-apply them to an existing transcript.
- **Agent Tool Integration**: Exposes `meeting_notes_list`, `meeting_notes_get`, and `meeting_notes_search` to DeepSeek Harness chat sessions so any agent can reference past meetings and follow up on action items.

## Prerequisites

1. **DeepSeek Harness** (`>= 0.2.2-rc.3`, tested on `0.3.0-rc.3`).
2. **Speech-to-Text enabled** in your DSH profile (e.g. `@deepseek-ai/dsh-experimental-voice-input-bundle`, which ships with DeepSeek Harness Desktop and supports both `deepseek-asr` and local `sensevoice-local`).
3. **A default chat model** configured in DeepSeek Harness settings (used automatically for live summaries, Q&A, and final minutes).

## Installation

### Install from GitHub

For **DSH Web / CLI**:
```bash
dsh plugin --profile web add github:caoyi1455-cy/dsh-meeting-notes
```

For **DSH Desktop (macOS)** (using the bundled CLI):
```bash
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" \
  plugin --profile desktop add github:caoyi1455-cy/dsh-meeting-notes
```

Restart DeepSeek Harness after installation, then open **Meeting Notes** from the left sidebar.

### Install from Local Clone (Development)

```bash
git clone https://github.com/caoyi1455-cy/dsh-meeting-notes.git
cd dsh-meeting-notes
npm run build
npm test

# Link into your profile (replace `desktop` with `web` if using Web profile)
dsh plugin --profile desktop add "link:$(pwd)"
```

## Local Data Storage

All meetings, settings, custom glossary rules, and optional WAV recordings are stored locally under:

```text
$DSH_HOME/meeting-notes/   # defaults to ~/.dsh/meeting-notes/
├── settings.json
├── meetings/<meeting-id>.json
└── audio/<meeting-id>.pcm
```

Deleting a meeting from the sidebar removes both its JSON record and its local audio file.

## Development

```bash
npm run build   # Builds lib/index.js and lib/client.js (zero dependencies)
npm test        # Runs Node.js native test suite (node --test)
```

## License

[MIT](LICENSE)
