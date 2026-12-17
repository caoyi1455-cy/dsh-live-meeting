# `dsh-meeting-notes`（DeepSeek Harness 会议实时记录插件）

[English](README.md) | 简体中文

面向 **DeepSeek Harness**（桌面端与 Web 端）的实时 AI 会议记录插件，提供类似豆包会议记录的体验：实时麦克风语音转写、滚动 AI 摘要、带时间戳手写笔记、会中实时追问、自定义术语纠偏与一键生成正式会议纪要。

- **零第三方运行时依赖**：纯 Node.js 构建，无需额外安装沉重依赖包，开箱即用。
- **完全遵循系统设置**：语音转写直接复用 DSH 内置 `ctx.speechToText`（自动跟随你的 DeepSeek ASR 或本地 SenseVoice 等配置），AI 摘要、会中追问与正式纪要直接调用你在 DSH 系统对话中设置的默认大模型（`ctx.agentDefaultModel` + `ctx.llm`），**不写死任何私有链路或模型**。
- **原生融入界面**：通过 DSH 官方 `sidebar.panellist` 与 `main` 插槽挂载，无需修改 DSH 源码，自动适配明暗主题与中英文界面。

## 核心功能

- **麦克风实时语音转写**：内置自适应底噪能量 VAD 断句与 400ms 前导静音缓冲（防止句首吞字）、实时声波指示；录音期间切换到主聊天界面查资料也不会中断录制。
- **滚动实时 AI 摘要**：录音过程中按设定节奏自动调用系统默认大模型增量更新「核心概要 / 议题要点 / 结论与关键信息 / 待办事项（负责人与时间节点）」，也支持随时手动刷新。
- **带时间戳手写笔记**：开会时随手记要点，自动绑定当前会议 `[MM:SS]` 时间戳并与左侧逐字稿对齐；AI 生成摘要与正式纪要时会自动融合你的手写笔记。
- **会中实时追问（「问会议」）**：随时追问「刚才最后几分钟讲了什么？」「列出目前所有待办和负责人」「有哪些未决分歧？」，AI 严格基于当前逐字稿与笔记作答并附时间戳。
- **一键正式纪要与多格式导出**：会后一键生成结构化 Markdown 正式会议纪要；支持下载 `.md` 纪要、`.srt` 字幕、完整 16kHz `.wav` 录音，或一键保存到当前工作区。
- **通用自定义术语纠偏**：内置本地词表（支持 `错词=正词` 或 `错词1|错词2=正词`），实时自动纠正行业专有名词，也支持修改词表后一键重新应用到当前会议。
- **联动 DSH Agent 对话**：自动注册 `meeting_notes_list`、`meeting_notes_get`、`meeting_notes_search` 三个 Agent 工具，在任意 DSH 对话中都可以直接让 AI 检索历史会议与跟进待办。

## 前置条件

1. **DeepSeek Harness**（`>= 0.2.2-rc.3`，已在 `0.3.0-rc.3` 桌面端实测通过）。
2. 已在 profile 中启用 DSH 语音输入包（如桌面端自带的 `@deepseek-ai/dsh-experimental-voice-input-bundle`，支持 `deepseek-asr` 云端识别或本地 `sensevoice-local`）。
3. 已在 DeepSeek Harness 设置中配置好默认对话大模型。

## 安装方式

### 从 GitHub 直接安装

**DSH Web / CLI 版**：
```bash
dsh plugin --profile web add github:caoyi1455-cy/dsh-meeting-notes
```

**DSH 桌面端（macOS）**（使用桌面端自带 CLI）：
```bash
"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" \
  plugin --profile desktop add github:caoyi1455-cy/dsh-meeting-notes
```

安装完成后重启 DeepSeek Harness，在左侧边栏点击「**会议记录**」即可使用。

### 从本地源码链接安装（二次开发）

```bash
git clone https://github.com/caoyi1455-cy/dsh-meeting-notes.git
cd dsh-meeting-notes
npm run build
npm test

# 挂载到你的 profile（Web 版请将 desktop 改为 web）
dsh plugin --profile desktop add "link:$(pwd)"
```

## 本地数据存放

所有会议记录、手写笔记、自定义术语词表与可选录音均仅保存在本机：

```text
$DSH_HOME/meeting-notes/   # 默认为 ~/.dsh/meeting-notes/
├── settings.json
├── meetings/<meeting-id>.json
└── audio/<meeting-id>.pcm
```

在界面删除会议时，对应的 JSON 记录与本地录音文件会一并清理。

## 开发与测试

```bash
npm run build   # 零依赖构建 lib/index.js 与 lib/client.js
npm test        # 运行 Node.js 原生单元测试（node --test）
```

## 开源协议

[MIT](LICENSE)
