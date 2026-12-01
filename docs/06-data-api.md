# 06 · 数据、接口与设置

## db.json（平台服务的全部业务数据）

位置：`MuseVideoStudio-Data/userData/data/db.json`（`store.js` 管理，防抖落盘）。

| 顶层键 | 内容 |
|---|---|
| `settings` | 全部设置（见下） |
| `projects` | 项目：主题、分镜 shots[]、decisions[]、editPlan、refs[] |
| `exports` | 成片记录：文件、时长、镜头数、qc 结果 |
| `batches` | 批量生产批次与逐项状态 |
| `publishes` / `publishAccounts` | 发布任务 / 发布账号墙 |
| `poolAccounts` | 引擎账号池的镜像信息（登录态以引擎为准） |
| `runHistory` / `publishHistory` | 经验回路原料（现截断 100/200，v0.13.0 改永久记忆库） |
| `usageStats` | 用量统计：总量、按天、按 Agent |
| `libraryCustom` | 用户对技能库的自定义增改 |

**铁律**：`store.load()` 必须给每个顶层键兜底默认值——缺键曾让智能生产在最后一步崩掉（v0.12.3 调试台抓到的真实事故）。新增顶层键时同步加兜底。

## HTTP API（server/index.js，前缀 /api）

| 分组 | 主要路由 |
|---|---|
| 状态 | `GET /api/state`（全量状态，界面与悬浮球都读它） |
| 项目 | `POST /api/projects`、`POST /api/projects/:id/smart-run`（智能生产）、`DELETE /api/projects/:id`、参考图 `POST /api/projects/:id/refs` |
| 批量 | `POST /api/batch`、`DELETE /api/batch/:id` |
| 成片 | `POST /api/exports/:id/tool`（工具箱）、文件直达 `/exports/<file>` |
| 发布 | `/api/publish` 增删查、`/api/publish/pending`（执行器轮询）、每平台状态 |
| 账号池 | `/api/pool-accounts`、`POST /api/pool-accounts/:id/proxy-test`（测出口，返回 IP/地区） |
| 设置/日志 | `POST /api/settings`、`GET /api/upstream-log`、`POST /api/logs/open` |
| 工作流 | `GET /api/workflows/export`、`POST /api/workflows/import` |
| MCP | `POST /api/mcp/install`（一键写入 Claude Desktop / Cursor 配置） |

## MCP Server（mcp/server.js）

零依赖、stdio 协议，7 个工具：查状态、建项目、智能生产、查成片、建发布任务等（以 server.js 的 tools 定义为准）。设置页可一键复制配置或一键写入客户端配置——MCP 的标准接入方式就是配置文件，没有协议层面的「一键连接」。

## 设置项（settings）

| 键 | 说明 |
|---|---|
| `upstreamBaseUrl` / 引擎 Key | 引擎地址与密钥（桌面版自动播种） |
| `agentPrompts` | 9 个 Agent 的自定义系统提示词（覆盖默认值） |
| `ttsVoice` | 配音音色 |
| `exportsDir` | 成片输出目录：**存相对路径**（相对程序根目录），运行时解析；设置接口会自动把程序目录内的绝对路径转相对 |
| 代理 | 引擎账号各自的代理（账号池里维护），测出口看 IP/国家/城市 |

## 工作流文件

导出格式 `{kind: 'muse-video-studio-workflow', version: 1, agentPrompts, libraryCustom, ttsVoice}`；导入时校验 kind、Agent 提示词白名单与长度（≤12000 字/个）。

## 升级与数据迁移

全部用户数据只在一个地方：`<程序目录>/MuseVideoStudio-Data/`（含 userData/data/db.json、记忆库 memory.db、日志、引擎 venv）。升级只有两种正确姿势：

1. **覆盖解压**：新版解压到旧版位置，文件覆盖，`MuseVideoStudio-Data` 不动。
2. **换新文件夹**：把旧版的 `MuseVideoStudio-Data` 整个复制到新版程序目录（与 exe 同级）再启动。

反例：解压到新文件夹又不搬数据夹——程序会走首启逻辑（从 %APPDATA% 旧位置一次性迁移，老数据多半不在那），看起来像「数据丢了」。排障时先确认 exe 同级有没有 `MuseVideoStudio-Data`、里面的 db.json 是不是最新。
