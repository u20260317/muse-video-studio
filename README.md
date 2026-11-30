# 🎬 Muse Video Studio

![version](https://img.shields.io/badge/version-0.11.1-0fa98a)
![platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-1a2138)
![electron](https://img.shields.io/badge/Electron-33-47848f)
![node](https://img.shields.io/badge/Node-20%2B-339933)
![ffmpeg](https://img.shields.io/badge/FFmpeg-bundled-007808)

**AI 视频创作与发布一体化平台**：一句话想法 → 虚拟剧组多智能体 + 决策引擎（带经验反馈回路，越用越准）→ Muse 视频生成 → FFmpeg 自动成片（拼接＋烧字幕＋混 BGM＋TTS 配音＋质检）→ 12 平台发布矩阵一键分发。短剧、祝福视频、带货、科普全品类通吃；支持参考图/人脸建模、批量生产（一行一个主题自动出片），适合抖音 / TikTok / YouTube Shorts 日更批量发布。全模块化架构，后期迭代只动对应模块。

桌面应用开箱即用：**muse2api 引擎、FFmpeg 全部内置**，双击打开自动准备环境、自动生成密钥、自动启动引擎，不用单独装服务、不用申请任何 API Key。

## ✨ 功能亮点

- **一体化桌面 App**（Electron）：内置 muse2api 引擎（自动建 Python 环境、装依赖，失败自动走系统代理/国内镜像），内置 FFmpeg/FFprobe 静态二进制
- **虚拟剧组多智能体**：编剧（大纲＋3 秒钩子＋结尾悬念）→ 美术（视觉圣经/人物连戏锁/3D 风格前言）→ 分镜（六段式镜头公式）→ 审片（导演门禁打分）→ 剪辑 Agent（字幕样式/BGM 音量/封面帧/标题）
- **116 条内置技能库**：题材技能包 ×7、提示词案例 ×10、剧组角色 ×8、运镜 ×12、负面词 ×10、FFmpeg 配方 ×12、Blender 3D 配方 ×15、调色预设 ×11、转场 ×11、标题钩子 ×14、字幕样式 ×6（出处见 `library/SOURCES.md`）
- **自动成片**：镜头归一化 → 拼接 → SRT 字幕烧录 → BGM 混音 → 导出 MP4＋SRT；成片可一键截封面、响度标准化（-14 LUFS）、压缩、套调色预设
- **多账号池**：账号在引擎管理面板统一导入，引擎自动轮换（应用菜单「上游 → 账号管理」应用内小窗打开）

## 🧱 架构

```
┌──────────────────────────────────────────────┐
│ Electron 桌面壳                               │
│  · 首启准备引擎（venv/依赖/密钥全自动）        │
│  · 账号管理小窗（内嵌引擎管理面板）            │
├──────────────────────────────────────────────┤
│ 平台服务（纯 Node，零依赖，:8787）             │
│  项目/分镜管理 · 生成队列 · 多智能体 · 技能库   │
│  FFmpeg 成片管线（内置二进制）                 │
├──────────────────────────────────────────────┤
│ muse2api 引擎（内置，:18610）                 │
│  把 muse.ai 封装成 OpenAI 兼容 API            │
│  /v1/videos · /v1/images · /v1/chat          │
└──────────────────────────────────────────────┘
```

## 🚀 快速开始

### 桌面版（推荐）

1. 从 Releases 下载对应平台的包，解压后双击 `Muse Video Studio`
2. 首次启动等右上角「上游」变绿（自动装引擎依赖，约 1–3 分钟）
3. 菜单「上游 → 账号管理」导入 Muse 账号（**务必用小号**，见下方风险说明）
4. 新建项目 → 输入一句话想法 → 「编剧＋分镜 一键生成」→「一键成片」

环境要求：Python 3.11+、Chrome（引擎运行需要）。

### 从源码运行

```bash
git clone https://github.com/u20260317/muse-video-studio.git
cd muse-video-studio
./scripts/fetch-upstream.sh   # 拉取 muse2api 引擎到 upstream/muse2api
npm install
npm run app                   # 桌面版
# 或只跑平台服务：./start.sh（Windows 用 start.bat），浏览器打开 http://127.0.0.1:8787
```

打包：`npm run dist:win` / `dist:mac` / `dist:linux`（ FFmpeg 二进制放 `bin/<platform>-<arch>/`，见 `bin/` 说明）。

## 📁 目录结构

| 目录 | 说明 |
|---|---|
| `electron/` | 桌面壳：引擎自启、密钥播种、账号管理窗、菜单 |
| `server/` | 平台后端（纯 Node）：API、生成队列、多智能体、FFmpeg 管线 |
| `web/` | 前端单页应用（原生 JS，无构建） |
| `library/` | 技能库（JSON）：技能包/提示词/角色/运镜/FFmpeg/3D/调色/转场/标题/字幕 |
| `upstream/` | muse2api 引擎（独立项目，`fetch-upstream.sh` 拉取，不在本仓库内） |
| `scripts/` | 辅助脚本 |

## ⚠️ 风险说明

本工具通过 muse2api 调用 Muse（muse.ai），属于**非官方**的逆向封装：存在账号风控、接口变动失效等风险。**请使用小号导入，不要用主力账号。** 生成内容用于平台变现时，还需遵守各平台对 AI 生成内容与重复内容的政策。

## 🙏 致谢

- [muse2api](https://github.com/czg86389-hub/muse2api) — 生成引擎
- [museAPI-video](https://github.com/LIUFelix2004/museAPI-video) — 平台形态参考
- [Muse4AI](https://github.com/andrew-babo/muse4ai) — 桌面一体化形态参考
- 技能库的方法论来源与许可证明细见 [`library/SOURCES.md`](library/SOURCES.md)

## 📄 License

[MIT](LICENSE)
