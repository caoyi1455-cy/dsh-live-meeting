# `dsh-live-meeting`（DeepSeek Harness 会议实时记录与会议助手插件）

[English](README.md) | 简体中文

[![npm](https://img.shields.io/npm/v/dsh-live-meeting)](https://www.npmjs.com/package/dsh-live-meeting)
[![awesome · DSH plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com/p/caoyi1455-cy/dsh-live-meeting/)
[![release](https://img.shields.io/github/v/release/caoyi1455-cy/dsh-live-meeting)](https://github.com/caoyi1455-cy/dsh-live-meeting/releases/tag/v0.3.0)
[![license](https://img.shields.io/github/license/caoyi1455-cy/dsh-live-meeting)](LICENSE)

<p align="center">
  <img src="https://raw.githubusercontent.com/caoyi1455-cy/dsh-live-meeting/main/assets/preview-zh.png" width="100%" alt="dsh-live-meeting v0.2.0 会议实时记录与独立会议助手界面预览（示例数据）">
</p>

面向 **DeepSeek Harness**（桌面端与 Web 端）的实时 AI 会议记录与会议助手插件，**全部逐字稿、笔记、临时资料库、词表与录音均仅保存在本机**（除非你主动启用远程知识库或远程解析 API）。

- **零第三方运行时依赖**：预构建 Host ESM 与 Client 模块包，无原生编译脚本，开箱即装。
- **无需另购第三方语音服务**：直接复用 DSH 内置 `ctx.speechToText`（支持 **免费离线本地 `sensevoice-local`** 或低成本云端 **`deepseek-asr`**），摘要与会议助手直接调用你在 DSH 中配置的任意大模型。
- **原生融入界面**：通过官方 `sidebar.panellist` 与 `main` 插槽挂载，自动适配明暗主题与中英文界面。

## v0.3.0 核心升级亮点

- **多路远程服务器知识库 API 并行检索（最多 6 路并发）**：
  - 支持自由增删多个独立远程知识库 API，每个库单独配置名称、开关、地址、API Key（本机 `0600` 权限存储，绝不回显明文）、检索模式、`Top-K` 及独立「测试连接」按钮；
  - 后端使用 `Promise.allSettled` 并发查询并轮询交错合并各库 Top 命中，总耗时只取决于最慢单路，单路宕机/超时绝不阻塞其余库；
  - 每条出处标注对应库名微标，旧版单源配置自动无痛迁移。
- **知识库未命中三层智能兜底（真联网 + 任意大模型）**：
  - 两阶段零拖慢流水线：先查本地资料与全部远程库，命中直接返回；未命中时优先尝试已配搜索 API（博查 / Tavily / Serper / SearXNG / 自定义）→ 自动解包并探测 DeepSeek Harness 宿主内置 `web_search` 工具（兼容 `layers.global.tools`）→ 开放百科/即时问答接口；
  - 联网仍未命中时，自动切换你在设置中自由指定的**兜底大模型**（也可直接选「大模型直接兜底」极速直答）；
  - **三态视觉严格区分内部口径与外部参考**：内部库翠绿 **`答`**、联网结果天蓝 **`网`**（带可点击外链或摘要）、AI 通用知识蓝紫 **`AI`**（标注模型名，绝不伪造链接）。
- **暂停 / 继续录音 & 结束后续录本场**：
  - 录音胶囊新增琥珀色 **`暂停录音`** 与 **`继续录音`** 按钮，中场休息随时暂停不占音轨；
  - 休眠/重载导致音轨失效时自动无缝重建继续录制；已结束会议也支持点击 **`继续本场录音`**，保留完整时长、逐字稿与参考资料。
- **高召回积极提问检测（Proactive，默认开启）& 防丢保护**：
  - 开会时领导常以陈述句随口提及事项——高召回模式将实质发言均视为隐含核查自动检索，同时精准拦截麦克风试音与寒暄；
  - 设置页新增后端版本能力校验、「已保存 X 个 · 启用 Y 个」状态徽章与防覆盖保护，杜绝未重启宿主时误丢配置。

## v0.2.0 核心升级亮点

- **全新三栏可拖拽工作台 + 独立「会议助手」框**：
  - 左侧 **实时逐字稿**、中栏独立 **会议助手**、右侧 **实时摘要与笔记**（与会议助手彻底分离）；
  - 三栏之间支持**平滑拖拽调整列宽**，双击分隔条一键恢复默认 `30% / 40% / 30%` 比例并自动记忆；
  - 「历史会议」侧栏默认收起，释放主屏空间；**实时逐字稿 / 手写笔记 / 问会议**统一「最新在上」，与会议助手方向一致。
- **零依赖本地临时知识库 + 跨场常驻资料包**：
  - 直接拖拽或上传 `.docx / .xlsx / .pptx / 文本型 .pdf / .md / .txt / .csv / .json / .html`（UTF-8 / GB18030 自动识别）；
  - 保留 Word 表格行、Excel Sheet 名与行号、PPT 页码，疑似纯扫描版 PDF 自动标黄提示；
  - 支持将本场资料一键存为命名「**常驻资料包**」，后续例会一键复用、重命名或删除。
- **会中实时自动答疑（「先列问题 → 紧接出答」）**：
  - 每检测到业务问题 **0ms 立刻**列出卡片，随即流式输出 1~3 句口述版答案与耗时；
  - 严格基于宿主映射的真实原文出处（点击展开原文摘录，支持一键「复制」「记入笔记」）；
  - 资料库无依据时明确提示 **`资料库没有该资料`**，绝不编造。
- **可选「远程服务器知识库 API」与「远程文档解析 / OCR API」**：
  - 在「设置」最顶部可直接连接兼容 `/v1/kb/search`（或自定义 `/search`）的远程知识库 API，**即使本地 0 上传文件**也能实时检索作答，并与本地资料支持「同时合并 / 本地优先 / 仅查远程」三种策略；
  - 另附可选远程文档解析/OCR 接口（兼容扫描件 PDF），所有 API Key 仅以 `0600` 权限保存在本机，绝不回显明文。
- **零延迟专有名词提准（< 1ms）**：
  - 自动从术语表、会议标题与参考资料中提取本场专词；
  - 内置零依赖中文拼音映射（398 个 ICU 校准锚点 + 工业多音字覆盖）与日常高频双字词保护，实现**上屏前同音秒纠**（`< 0.7ms`）+ **汉字/拼音双通道 BM25 检索**（120 分块平均 `< 0.5ms`）；
  - 自动将本场专词作为热词 `prompt` 透传给支持该参数的语音引擎（不支持自动降级）及会议助手上下文。

## 语音引擎与费用对比

| 语音引擎 | 运行位置 | 费用说明 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **`SenseVoiceSmall (INT8)`** (`sensevoice-local`) | **完全本机离线（CPU）** | **0 元完全免费** | 内部/涉密会议（音频不出本机）；加载约占 1 GB 内存 |
| **`DeepSeek ASR`** (`deepseek-asr`) | DeepSeek 云端（`/v1/tools/asr`） | 刊例约 0.78 元/小时（5 折约 **0.39 元/小时**，且 VAD 自动过滤静音不上传计费） | 公开会议、低内存笔记本（不占本机内存） |

> 实时摘要、会议助手、会中追问与正式纪要复用顶栏所选大模型（默认跟随 DSH 系统对话模型）；选本地/内网模型即可实现全链路 0 元离线。

## 其他核心功能

- **麦克风实时语音转写**：自适应底噪能量 VAD 自动断句与 400ms 前导缓冲（防句首吞字）、实时声波指示；切换侧边栏也不会中断录音。
- **大模型自由切换**：顶栏按供应商分组列出你在 DSH 中配置的所有模型，默认跟随系统对话大模型，切换即生效并自动记住。
- **滚动实时 AI 摘要与正式纪要改写**：录音过程中自动整理「核心概要 / 议题要点 / 结论 / 待办事项」；一键生成 Markdown 纪要后支持自然语言改写、手动编辑与撤销回退。
- **带时间戳手写笔记与「问会议」**：笔记自动对齐 `[MM:SS]`；「问会议」同步融合逐字稿、笔记、本地参考资料与远程知识库。
- **自定义术语纠偏**：本地配置 `错词=正词` 或 `错词1|错词2=正词` 规则，实时纠错或一键重新应用（同步触发拼音专词纠偏）。
- **多格式导出与 Agent 联动**：导出 `.md` 纪要、`.srt` 字幕、完整 16kHz `.wav` 录音及保存到工作区；注册 3 个 Agent 工具（`meeting_notes_list`、`meeting_notes_get`、`meeting_notes_search`）。

## 1 分钟快速开始

1. **前置条件**：DeepSeek Harness `>= 0.2.2-rc.3`（已在 `0.3.0-rc.3` 桌面端实测），已启用内置语音输入包（`@deepseek-ai/dsh-experimental-voice-input-bundle`），并配置好至少一个对话大模型。
2. **安装**：
   - **推荐方式（GitHub Release 预构建包，免编译）**：
     ```bash
     dsh plugin --profile web add https://github.com/caoyi1455-cy/dsh-live-meeting/releases/download/v0.3.0/dsh-live-meeting-0.3.0.tgz
     ```
   - **通过 npm 安装**（若刚发布新版尚未同步至 npm，请优先使用上方 GitHub Release 预构建包）：
     ```bash
     dsh plugin --profile web add dsh-live-meeting
     ```
   - **从 GitHub 源码安装**：
     ```bash
     dsh plugin --profile web add github:caoyi1455-cy/dsh-live-meeting
     ```
3. **开始记录**：重启 DeepSeek Harness，点击左侧边栏「**会议记录**」；需要资料支撑时，在中栏「**会议助手**」上传参考文件，或点击「**连接远程库**」填入远程知识库 API，选择语音引擎后点击 **开始记录** 即可。

## 本地数据存放

所有会议记录、手写笔记、临时参考库、常驻资料包、术语词表与可选录音均仅保存在本机：

```text
$DSH_HOME/meeting-notes/   # 默认位于 ~/.dsh/meeting-notes/
├── settings.json          # 含远程 API Key 时自动设为 0600 权限
├── meetings/<meeting-id>.json
├── kb/<meeting-id>/index.json
├── packs/<pack-id>.json
└── audio/<meeting-id>.pcm
```

## 开发与测试

```bash
npm run build   # 零依赖构建 lib/index.js 与 lib/client.js
npm test        # 运行 Node.js 原生单元测试（node --test）
```

## 开源协议

[MIT](LICENSE)
