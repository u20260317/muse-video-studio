<div align="center">

<img src="docs/assets/banner.png" alt="Muse Video Studio" width="100%">

<img src="https://img.shields.io/badge/version-0.12.4-d4af37" alt="version">
<img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-1a2138" alt="platform">
<img src="https://img.shields.io/badge/Electron-33-47848f" alt="electron">
<img src="https://img.shields.io/badge/Node-20%2B-339933" alt="node">
<img src="https://img.shields.io/badge/FFmpeg-bundled-007808" alt="ffmpeg">
<img src="https://img.shields.io/badge/license-MIT-green" alt="license">

**一句话想法 → 虚拟剧组多智能体 + 决策引擎（带经验反馈回路）→ Muse 视频生成 → FFmpeg 自动成片 → 12 平台发布矩阵**

[功能亮点](#-功能亮点) · [界面预览](#-界面预览) · [快速开始](#-快速开始) · [设计文档](docs/README.md) · [更新日志](CHANGELOG.md) · [Releases](https://github.com/u20260317/muse-video-studio/releases)

</div>

短剧、祝福视频、带货、科普全品类通吃；支持参考图/人脸建模、批量生产（一行一个主题自动出片），适合抖音 / TikTok / YouTube Shorts 日更批量发布。全模块化架构，后期迭代只动对应模块——**先读 [设计文档](docs/README.md)，人或 AI 都能秒懂全局**。

桌面应用开箱即用：**muse2api 引擎、FFmpeg 全部内置**，双击打开自动准备环境、自动生成密钥、自动启动引擎，不用单独装服务、不用申请任何 API Key。全部数据放在程序目录内（便携，不占 C 盘）。

## ✨ 功能亮点

- **一体化桌面 App**（Electron）：内置 muse2api 引擎（自动建 Python 环境、装依赖），内置 FFmpeg；系统托盘 + 桌面悬浮球，后台生产不打扰
- **虚拟剧组 9 个 Agent**：策划（选技能包）→ 编剧 → 美术（视觉圣经/连戏锁/视觉母题）→ 分镜（六段式公式）→ 审片门禁（打分回炉）→ 提示词工程师 → 剪辑（转场/字幕/声音策略/统一调色）→ 发布文案；每个 Agent 的系统提示词都可自定义
- **决策引擎 + 经验反馈回路**：审片不过自动回炉、生成失败按类型自适应重试、历史战绩反哺下一次决策
- **自动成片**：镜头归一化 → xfade 拼接 → 统一调色 → ASS 字幕烧录（真实像素字号，杜绝溢出）→ TTS 配音 + BGM 混音 → 片尾落版 → 五项质检（黑屏/静音/字幕适配/时长/音量）
- **成片工具箱**：17 个工具（调色/裁剪/变速/转画幅/GIF/水印/大字封面…）+ Pinterest 式瀑布流成片库
- **批量生产**：一行一个主题，全自动出片，适合日更
- **12 平台发布矩阵**：抖音/快手/B站/小红书/视频号/百家号/头条号/番茄/微博 + YouTube/TikTok/Instagram；每平台多账号独立登录窗，AI 按平台写文案，支持定时发布
- **技能库**：116+ 条内置（题材技能包/提示词/运镜/调色/转场/标题钩子/FFmpeg 配方…），用户可自定义增改；工作流（提示词+技能库）可导出/导入
- **多账号池**：每账号独立登录窗、会话隔离、自动轮换，代理出口 IP/地区可见
- **MCP 接入**：内置 MCP Server（7 个工具），Claude Desktop / Cursor 可直接驱动生产

## 🖼 界面预览

<div align="center">

<img src="docs/assets/ui-create.jpg" alt="创作台" width="49%">
<img src="docs/assets/ui-library.jpg" alt="成片库" width="49%">

<img src="docs/assets/ui-batch.jpg" alt="批量生产" width="49%">
<img src="docs/assets/ui-dash.jpg" alt="数据看板" width="49%">

</div>

## 🧱 架构

```
┌──────────────────────────────────────────────────┐
│ 界面层：Electron 桌面壳 / 浏览器 Web UI（同一套）   │
├──────────────────────────────────────────────────┤
│ 平台服务（纯 Node，零依赖，:8787）                 │
│  多 Agent + 决策引擎 · 生成队列 · FFmpeg 成片管线  │
│  发布矩阵 · 经验库 · MCP Server                   │
├──────────────────────────────────────────────────┤
│ muse2api 引擎（内置，:18610）                     │
│  把 muse.ai 封装成 OpenAI 兼容 API                │
│  /v1/videos · /v1/images · /v1/chat              │
└──────────────────────────────────────────────────┘
```

详细设计（模块职责、流水线、Agent 规则、剪辑/质检、发布、数据/API、踩坑清单）见 **[docs/](docs/README.md)**。

## 🚀 快速开始

### 桌面版（推荐）

1. 从 [Releases](https://github.com/u20260317/muse-video-studio/releases) 下载对应版本解压，双击 `Muse Video Studio`
2. 首次启动等右上角「上游」变绿（自动装引擎依赖，约 1–3 分钟）
3. 菜单「上游 → 账号管理」导入 Muse 账号（**务必用小号**，见下方风险说明）
4. 新建项目 → 输入一句话想法 → 「智能生产」一键出片

环境要求：Python 3.11+、Chrome（引擎运行需要）。

### 升级到新版本

从 [Releases](https://github.com/u20260317/muse-video-studio/releases) 下载新版 zip 后，二选一：

1. **覆盖解压（推荐）**：把新版解压到旧版所在位置，让新文件覆盖旧文件——`MuseVideoStudio-Data` 文件夹原样保留，账号、项目、记忆库、设置全都在。
2. **解压到新文件夹**：先把旧版的 `MuseVideoStudio-Data` 整个文件夹复制到新版程序目录（和 `Muse Video Studio.exe` 放一起），再启动新版。

⚠️ 升级时不要删 `MuseVideoStudio-Data`：它是唯一的数据所在（账号、项目、成片记录、记忆库 memory.db 都在里面），删了等于清空全部数据。

### 从源码运行

```bash
git clone https://github.com/u20260317/muse-video-studio.git
cd muse-video-studio
./scripts/fetch-upstream.sh   # 拉取 muse2api 引擎到 upstream/muse2api
npm install
npm run app                   # 桌面版
# 或纯 Web 模式：./start-web.sh（Windows 用 start-web.bat），浏览器打开 http://127.0.0.1:8787
# 无账号调试：node tools/mock-engine.js 起模拟上游，可跑通全链路（见 docs/07）
```

打包：`npm run dist:win` / `dist:mac` / `dist:linux`；Windows 打包后需跑 `node tools/stamp-icon.js` 盖图标（原因见 docs/07 踩坑清单）。

## 📁 目录结构

| 目录 | 说明 |
|---|---|
| `electron/` | 桌面壳：引擎自启、账号小窗、发布执行器、托盘、悬浮球 |
| `server/` | 平台后端（纯 Node）：API、决策引擎、多 Agent、生成队列、FFmpeg 管线 |
| `web/` | 前端单页应用（原生 JS，无构建） |
| `library/` | 技能库（JSON） |
| `mcp/` | MCP Server |
| `tools/` | 模拟上游（调试台）、exe 图标盖章工具 |
| `docs/` | 设计文档（架构/流水线/Agent/剪辑质检/发布/数据API/开发指南） |
| `upstream/` | muse2api 引擎（独立项目，`fetch-upstream.sh` 拉取） |

## ⚠️ 风险说明

本工具通过 muse2api 调用 Muse（muse.ai），属于**非官方**的逆向封装：存在账号风控、接口变动失效等风险。**请使用小号导入，不要用主力账号。** 生成内容用于平台变现时，还需遵守各平台对 AI 生成内容与重复内容的政策。

## 🙏 致谢

- [muse2api](https://github.com/czg86389-hub/muse2api) — 生成引擎
- [museAPI-video](https://github.com/LIUFelix2004/museAPI-video) — 平台形态参考
- [Muse4AI](https://github.com/andrew-babo/muse4ai) — 桌面一体化形态参考
- [Concat](https://github.com/jub0t/Concat) — 开源剪映替代品，剪辑层设计参考（自动字幕、音频处理、特效/转场目录、导出预设、MCP 剪辑工具面）；AGPL 项目，仅借鉴设计，不使用其代码
- 技能库的方法论来源与许可证明细见 [`library/SOURCES.md`](library/SOURCES.md)

## 📄 License

[MIT](LICENSE)
