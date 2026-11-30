# 07 · 开发维护指南

## 本地运行（三种姿势）

| 姿势 | 命令 | 用途 |
|---|---|---|
| 桌面版 | `npm run app` | 完整功能（引擎自启、账号窗、发布执行器、托盘、悬浮球） |
| Web 版 | `./start-web.sh` / `start-web.bat` | 只起平台服务，浏览器开 http://127.0.0.1:8787 |
| 调试台 | 见下 | 无真实账号跑通全链路，**改完代码必跑** |

## 调试台（tools/mock-engine.js）

模拟引擎（muse2api 同形接口，端口 18699）：假的 chat 分发（按系统提示词识别是哪个 Agent）、假的视频/图片任务（FFmpeg 现场生成渐变素材）。用法：

```bash
node tools/mock-engine.js &                       # 模拟上游
MVS_DATA_DIR=/tmp/bench node server/index.js &    # 平台服务指向上面的数据目录
# db.json 的 settings.upstreamBaseUrl 写 http://127.0.0.1:18699，然后在 Web 界面跑一次批量生产
```

验收标准：批量任务 done、成片时长对、质检绿、决策日志完整。注意 mock 里**审片的识别要在分镜之前**（审片提示词里也含「分镜」二字）。

## 扩展配方

**加一个 Agent**：agents.js 加 `*_SYS` 默认提示词 + 调用函数 → director/index 接线 → 设置页 Agent 名单加一项（白名单在工作流导入处也要同步）→ 用量 tag 登记。
**加一个平台**：见 [05](05-publish.md) 的三步。
**加一个成片工具**：edit.js 的 `exportTool` 加分支（输入成片文件、输出新文件）→ app.js 成片卡详情区加按钮 → 真机验一遍输出可播。
**加一个技能库条目**：library/ 对应 JSON 加条目（保持字段结构），或在界面里走用户自定义（libraryCustom）。

## 构建与发布

```bash
npx electron-builder --win --dir     # 产物 dist/win-unpacked
node tools/stamp-icon.js             # 必做：把莲花图标+版本信息盖进 exe（见踩坑 1）
```

- 版本号在 package.json；每次发版同步 CHANGELOG.md 顶部加一节。
- 大包交付走分卷（45MB/卷）+ 直链 + 代码块形式的合并命令（用户定的规矩）；GitHub Release 附单文件 zip。
- 代码推送：只在用户确认后推（仓库 u20260317/muse-video-studio）。

## 踩坑清单（每条都是真金白银）

1. **exe 图标**：Linux 上 electron-builder 盖图标靠 wine，没 wine 静默跳过 → 构建后必须跑 `tools/stamp-icon.js` 并抽验 exe 资源。
2. **字幕 PlayRes**：烧字幕必须走 ASS 适配层（[04](04-edit-qc.md)），谁再用 force_style 烧 SRT 谁埋雷。
3. **引擎日志乱码**：子进程环境必须带 `PYTHONUTF8=1 / PYTHONIOENCODING=utf-8`，否则中文 Windows 上引擎日志是 GBK 乱码。
4. **测出口 422**：引擎 `proxy/test` 必须带账号的原始 proxy 对象做 body，空 body 直接 422。
5. **db 顶层键兜底**：store.load() 缺键兜底，少一个崩一片（见 [06](06-data-api.md)）。
6. **git add -A**：开发模式会在项目目录生成 `MuseVideoStudio-Data/`，提交前先看 `git status`，别把运行时数据扫进仓库（已 gitignore，仍要确认）。
7. **probe 别用 run()**：run() 失败只留 stderr 尾部 800 字，会截断 `ffmpeg -i` 开头的 Duration 行（见 [04](04-edit-qc.md)）。
8. **CDP 走代理**：引擎子进程环境要注入 `NO_PROXY=127.0.0.1,localhost`，否则本机 CDP 检查会被系统代理绕出去超时。
9. **ffmpeg 选型**：包内是 gyan 8.x 全量版（79MB，滤镜齐）。别换新版「essentials」——9.1 的单文件 106MB 更大；换任何构建前先核对 libass/libfreetype/libx264 与用到的滤镜清单。

## 路线图

- **v0.13.0 记忆库 + 技能自进化**（已定方案）：永久记忆（运行/镜头/发布/案例/教训全量落盘，不再截断）→ 高分案例自动入库并注入同题材新项目 → 技能战绩统计与界面徽章 → 高分提示词变体捕获/轮换/晋升。存储层说明：桌面壳内置 Node 无 node:sqlite 且原生 sqlite 库会破坏零依赖打包，故用事件流存储 + 存储接口抽象，规模内等价、未来可换。
- 未做：发布后数据回查、真 Chrome 发布模式（小红书）、声音克隆、本地模型（ComfyUI 类）上游适配。
