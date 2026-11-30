# 01 · 系统架构

## 三层结构

```
┌─────────────────────────────────────────────────────────────┐
│  界面层（二选一，同一套 Web UI）                              │
│  · Electron 桌面壳（electron/main.js）：窗口/托盘/菜单        │
│  · 浏览器直开 http://127.0.0.1:8787（Web 模式，功能相同）     │
│  前端：web/（原生 JS 单页应用，无构建步骤）                    │
├─────────────────────────────────────────────────────────────┤
│  平台服务（server/，纯 Node 零依赖，端口 8787）               │
│  项目/批量/发布的数据与 API · 多 Agent 与决策引擎             │
│  生成队列 · FFmpeg 剪辑管线 · 质检 · TTS · MCP Server        │
├─────────────────────────────────────────────────────────────┤
│  生成引擎 muse2api（upstream/，Python，端口 18610）           │
│  把 muse.ai 网页端封装成 OpenAI 兼容 API                     │
│  /v1/chat/completions · /v1/videos · /v1/images · /admin     │
│  由 Electron 主进程负责拉起（建 venv、装依赖、播种密钥）      │
└─────────────────────────────────────────────────────────────┘
```

要点：**平台服务不依赖 Electron**。`node server/index.js` 就能独立跑全功能（账号小窗、发布执行器这两个 Electron 能力除外），这是 Web 模式与调试台成立的基础。

## 模块清单（server/）

| 文件 | 职责（一句话） | 主要被谁调用 |
|---|---|---|
| `index.js` | HTTP API 路由总入口 + 静态文件 + 状态聚合 | 前端、MCP、Electron 执行器 |
| `store.js` | JSON 数据库（db.json）读写、目录与路径解析（相对化） | 所有模块 |
| `upstream.js` | muse2api 客户端：chat（带重试/标签统计）、视频/图片任务、账号池、测出口 | agents、queue |
| `agents.js` | 9 个 Agent 的默认提示词与调用封装、JSON 修复/抢救 | director、index |
| `director.js` | 决策引擎：编排一次「智能生产」的全过程并记录决策日志 | batch、index |
| `batch.js` | 批量生产：一行一个主题，串行跑 director | index |
| `queue.js` | 镜头生成队列：串行提交引擎、轮询、下载、失败分类 | director、index |
| `edit.js` | FFmpeg 管线：归一化/拼接/转场/调色/字幕/TTS 混音/导出/质检/成片工具箱 | director、index |
| `tts.js` | edge-tts 配音合成与缓存 | edit |
| `publish.js` | 发布平台注册表（12 平台）与任务数据 | index、Electron 执行器 |
| `insights.js` | 经验库：运行/发布历史 → 规律与教训文本，喂回策划与提示词 Agent | director、agents |
| `usage.js` | 用量统计（按天/按 Agent） | upstream、index |
| `mcp/server.js` | MCP Server（stdio，7 个工具），供 Claude Desktop/Cursor 等调用 | 外部 AI 工具 |

## Electron 壳（electron/main.js）独有能力

| 能力 | 说明 |
|---|---|
| 引擎生命周期 | 准备 Python venv、装依赖（含 edge-tts）、生成并播种 API Key、拉起/守护引擎进程，日志进 `MuseVideoStudio-Data/logs/` |
| 账号小窗 | 每个 Muse 账号一个隔离 partition 的登录窗，登录后自动同步 cookie 到引擎账号池并轮换 |
| 引擎管理台换肤 | 打开引擎自带管理页时注入 `electron/admin-theme.css`（只改 CSS 变量，不动功能） |
| 发布执行器 | 轮询待发布任务，用每平台配方（选择器/步骤）在隔离窗口里自动上传发布；不确定就停在「待手动」 |
| 便携数据 | userData/sessionData 指向 `<程序目录>/MuseVideoStudio-Data/`，首启从旧 %APPDATA% 位置一次性迁移 |

## 进程与端口

| 进程 | 端口 | 说明 |
|---|---|---|
| 平台服务 | 8787 | Web UI 与全部 API |
| muse2api 引擎 | 18610 | 仅本机；平台服务经 `settings.upstreamBaseUrl` 访问 |
| 引擎管理台 | 同 18610 的 `/admin` | 在 App 内以小窗打开 |

## 数据目录（全部在程序目录内）

```
MuseVideoStudio-Data/
├─ userData/            Electron 数据（账号 partition、accounts.json）
│  └─ data/             平台服务数据（MVS_DATA_DIR 指向这里）
│     ├─ db.json        全部业务数据（见 06）
│     ├─ media/         镜头素材、参考图、TTS 缓存
│     ├─ exports/       成片（mp4 + srt + 封面）
│     ├─ uploads/       用户上传（BGM 等）
│     └─ tmp/           剪辑临时目录（导出后自动清理）
└─ logs/                upstream.log / upstream-setup.log / platform.log（每行带时间戳）
```
