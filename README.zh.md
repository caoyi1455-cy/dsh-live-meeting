# `dsh-live-meeting`（DeepSeek Harness 会议实时记录插件）

[English](README.md) | 简体中文

[![npm](https://img.shields.io/npm/v/dsh-live-meeting)](https://www.npmjs.com/package/dsh-live-meeting)
[![awesome · DSH plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com/p/caoyi1455-cy/dsh-live-meeting/)
[![release](https://img.shields.io/github/v/release/caoyi1455-cy/dsh-live-meeting)](https://github.com/caoyi1455-cy/dsh-live-meeting/releases/tag/v0.1.0)
[![license](https://img.shields.io/github/license/caoyi1455-cy/dsh-live-meeting)](LICENSE)

<p align="center">
  <img src="https://raw.githubusercontent.com/caoyi1455-cy/dsh-live-meeting/main/assets/preview-zh.png" width="100%" alt="dsh-live-meeting 会议实时记录界面示意图（示例数据）">
</p>

面向 **DeepSeek Harness**（桌面端与 Web 端）的实时 AI 会议记录插件，复刻豆包会议记录核心体验，**全部逐字稿、笔记、词表与录音均仅保存在本机**。

- **零第三方运行时依赖**：预构建 Host ESM 与 Client 模块包，无原生编译脚本，开箱即装。
- **无需另购第三方语音服务**：直接复用 DSH 内置 `ctx.speechToText`（支持 **免费离线本地 `sensevoice-local`** 或低成本云端 **`deepseek-asr`**），摘要与改写直接调用你在 DSH 中配置的任意大模型。
- **原生融入界面**：通过官方 `sidebar.panellist` 与 `main` 插槽挂载，自动适配明暗主题与中英文界面。

## 语音引擎与费用对比

| 语音引擎 | 运行位置 | 费用说明 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **`SenseVoiceSmall (INT8)`** (`sensevoice-local`) | **完全本机离线（CPU）** | **0 元完全免费** | 内部/涉密会议（音频不出本机）；加载约占 1 GB 内存 |
| **`DeepSeek ASR`** (`deepseek-asr`) | DeepSeek 云端（`/v1/tools/asr`） | 刊例约 0.78 元/小时（5 折约 **0.39 元/小时**，且 VAD 自动过滤静音不上传计费） | 公开会议、低内存笔记本（不占本机内存） |

> 实时摘要、会中追问与正式纪要复用顶栏所选大模型（默认跟随 DSH 系统对话模型）；选本地/内网模型即可实现全链路 0 元离线。

## 核心功能

- **麦克风实时语音转写**：内置自适应底噪能量 VAD 自动断句与 400ms 前导缓冲（防句首吞字）、实时声波指示；切回主聊天界面查资料也不会中断录音。
- **大模型自由切换**：顶栏按供应商分组列出你在 DSH 中配置的所有模型，默认跟随系统对话大模型，切换即生效并自动记住。
- **滚动实时 AI 摘要**：录音过程中自动增量整理「核心概要 / 议题要点 / 结论与关键信息 / 待办事项（负责人与节点）」，也可随时手动刷新。
- **正式纪要 AI 指令改写、手动编辑与撤销**：一键生成完整 Markdown 纪要后，可输入自然语言修改要求（或点快捷风格按钮）让 AI 对照原声重写，支持直接手改和一键撤销回退上一版。
- **带时间戳手写笔记**：会中随手记要点，自动绑定 `[MM:SS]` 时间戳并与逐字稿对齐；AI 总结与生成纪要时会自动融合你的笔记。
- **会中实时追问（「问会议」）**：随时追问会议内容，AI 严格基于当前逐字稿与笔记作答并附时间戳。
- **自定义术语纠偏**：本地配置 `错词=正词` 或 `错词1|错词2=正词` 规则，实时纠错或一键重新应用到当前会议。
- **多格式导出与 Agent 联动**：支持导出 `.md` 纪要、`.srt` 字幕、完整 16kHz `.wav` 录音及保存到工作区；注册 3 个 Agent 工具（`meeting_notes_list`、`meeting_notes_get`、`meeting_notes_search`），主对话可直接检索历史会议。

## 1 分钟快速开始

1. **前置条件**：DeepSeek Harness `>= 0.2.2-rc.3`（已在 `0.3.0-rc.3` 桌面端实测），已启用内置语音输入包（`@deepseek-ai/dsh-experimental-voice-input-bundle`），并配置好至少一个对话大模型。
2. **安装**：
   - **推荐方式（应用内 / `dshmarket` 一键装）**：打开 **插件 → 添加插件**（或 **插件市场**），输入 **`dsh-live-meeting`**（新版本发布 24 小时内尝鲜可输入 **`dsh-live-meeting@0.1.0`**），点击 **安装**。
   - **命令行通过 npm 安装（`dsh web`）**：
     ```bash
     dsh plugin --profile web add dsh-live-meeting
     # 若为 24 小时内刚发布的新版本，请指定版本号：
     # dsh plugin --profile web add dsh-live-meeting@0.1.0
     ```
   - **命令行通过 GitHub Release 预构建包安装**（免编译）：
     ```bash
     dsh plugin --profile web add https://github.com/caoyi1455-cy/dsh-live-meeting/releases/download/v0.1.0/dsh-live-meeting-0.1.0.tgz
     ```
   - **从 GitHub 源码安装**：
     ```bash
     dsh plugin --profile web add github:caoyi1455-cy/dsh-live-meeting
     ```
3. **开始记录**：重启 DeepSeek Harness，点击左侧边栏「**会议记录**」，选择 `SenseVoiceSmall (INT8)`（0 元离线）或 `DeepSeek ASR`，点击 **开始记录** 即可。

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
