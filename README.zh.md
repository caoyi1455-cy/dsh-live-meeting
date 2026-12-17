# `dsh-live-meeting`（DeepSeek Harness 会议实时记录插件）

[English](README.md) | 简体中文

<p align="center">
  <img src="assets/icon-180.png" width="84" alt="dsh-live-meeting icon">
</p>

面向 **DeepSeek Harness**（桌面端与 Web 端）的实时 AI 会议记录插件：麦克风实时语音转写、滚动 AI 摘要、带时间戳手写笔记、会中实时追问、正式纪要指令改写与多格式导出。

- **零第三方运行时依赖**：预构建 Host ESM 与 Client 模块包，无原生编译脚本，开箱即装。
- **复用 DSH 原生语音与大模型**：语音识别直接调用 `ctx.speechToText`（支持云端 `deepseek-asr` 或免费离线本地 `sensevoice-local`）；摘要/问答/纪要默认跟随系统对话模型（`ctx.agentDefaultModel`），也支持在顶栏随时切换 `ctx.llm` 中配置的任意模型。
- **原生融入界面**：通过官方 `sidebar.panellist` 与 `main` 插槽挂载，自动适配明暗主题与中英文界面。

## 核心功能

- **麦克风实时语音转写**：内置自适应底噪能量 VAD 自动断句与 400ms 前导缓冲（防句首吞字）、实时声波指示；切回主聊天界面查资料也不会中断录音。
- **大模型自由切换**：顶栏按供应商分组列出你在 DSH 中配置的所有模型，默认跟随系统对话大模型，切换即生效并自动记住。
- **滚动实时 AI 摘要**：录音过程中自动增量整理「核心概要 / 议题要点 / 结论与关键信息 / 待办事项（负责人与节点）」，也可随时手动刷新。
- **正式纪要 AI 指令改写、手动编辑与撤销**：一键生成完整 Markdown 纪要后，可输入自然语言修改要求（或点快捷风格按钮）让 AI 按原声重写，支持直接手改和一键撤销回退上一版。
- **带时间戳手写笔记**：会中随手记要点，自动绑定 `[MM:SS]` 时间戳并与逐字稿对齐；AI 总结与生成纪要时会自动融合你的笔记。
- **会中实时追问（「问会议」）**：随时追问会议内容，AI 严格基于当前逐字稿与笔记作答并附时间戳。
- **自定义术语纠偏**：本地配置 `错词=正词` 或 `错词1|错词2=正词` 规则，实时纠错或一键重新应用到当前会议。
- **多格式导出与 Agent 联动**：支持导出 `.md` 纪要、`.srt` 字幕、完整 16kHz `.wav` 录音及保存到工作区；注册 3 个 Agent 工具（`meeting_notes_list`、`meeting_notes_get`、`meeting_notes_search`），主对话可直接检索历史会议。

## 前置条件

1. **DeepSeek Harness**（`>= 0.2.2-rc.3`，已在 `0.3.0-rc.3` 桌面端实测）。
2. 在 profile 中启用了 DSH 语音输入包（如桌面端内置的 `@deepseek-ai/dsh-experimental-voice-input-bundle`）。
3. 在 DeepSeek Harness 设置中至少配置了一个可用对话大模型。

## 安装方式

### 通过 GitHub Release 预构建包安装（推荐，免构建）

**命令行（`dsh web`）**：
```bash
dsh plugin --profile web add https://github.com/caoyi1455-cy/dsh-live-meeting/releases/download/v0.1.0/dsh-live-meeting-0.1.0.tgz
```

**DSH 桌面端**：打开 **插件 → 添加插件**（或在 `dshmarket` 插件市场中搜索安装），粘贴上方 `.tgz` 预构建包地址，点击 **安装** 并重启 DeepSeek Harness，随后在左侧边栏点击「**会议记录**」即可使用。

### 从 GitHub 仓库直接安装

```bash
dsh plugin --profile web add github:caoyi1455-cy/dsh-live-meeting
```

## 本地数据存放

所有会议记录、手写笔记、术语词表与可选录音均仅保存在本机：

```text
$DSH_HOME/meeting-notes/   # 默认位于 ~/.dsh/meeting-notes/
├── settings.json
├── meetings/<meeting-id>.json
└── audio/<meeting-id>.pcm
```

## 开发与测试

```bash
npm run build   # 零依赖构建 lib/index.js 与 lib/client.js
npm test        # 运行 Node.js 原生单元测试（node --test）
```

## 开源协议

[MIT](LICENSE)
