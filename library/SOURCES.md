# 内置库来源与许可证说明

本项目的 `library/` 内容为**原创编写与方法论改编**，未整段复制任何仓库的原文。方法论与结构参考了以下开源项目（调研于 2026-11-30），特此致谢与署名：

| 项目 | 许可证 | 借鉴点 |
|---|---|---|
| [czg86389-hub/muse2api](https://github.com/czg86389-hub/muse2api) | MIT | 上游生成引擎（独立项目，随包分发，保留其自身 LICENSE） |
| [LIUFelix2004/museAPI-video](https://github.com/LIUFelix2004/museAPI-video) | 见其仓库 | 平台层三页式设计、灵感库形态 |
| [imaginevid/Awesome-muse-video-prompts-and-skills](https://github.com/imaginevid/Awesome-muse-video-prompts-and-skills) | CC BY 4.0 | 「镜头简报公式」结构（公式文本经 museAPI-video 以 CC BY 4.0 署名转载，本项目沿用其署名） |
| [zenstory-ai/drama-skills](https://github.com/zenstory-ai/drama-skills) | MIT | 短剧流水线方法论：连戏锁（角色一致性固定短语）、对白估时（中文约 4 字/秒）、钩子与集尾悬念、审查环节 |
| [LuoJiangYong/muse-video-skill](https://github.com/LuoJiangYong/muse-video-skill) | MIT | 六角色虚拟剧组分工（导演/编剧/摄影/美术/特效/声音）与阶段门禁思路 |
| [masonmosen/muse-video-prompt-skill](https://github.com/masonmosen/muse-video-prompt-skill) | MIT | Muse 视频六段式提示词结构、抽帧审片思路 |
| [jnMetaCode/ai-shortfilm-prompts](https://github.com/jnMetaCode/ai-shortfilm-prompts) | templates/ 为 MIT（其 prompts/ 目录为保留所有权利，本项目**未使用**) | 运镜库与负面提示词库的分类方式（条目为本项目原创编写） |
| [siri2moon/moonreel](https://github.com/siri2moon/moonreel) | MIT | 同栈流水线结构与垂类模板思路 |
| FFmpeg 官方文档（ffmpeg.org） | — | `library/ffmpeg-skills.json` 的命令配方按官方文档原创编写（竖屏填充/字幕烧录/响度标准化/循环/水印等） |
| Blender 官方文档（docs.blender.org / bpy API） | — | `library/3d-skills.json` 的 Blender Python 配方按官方 bpy API 原创编写（布光/相机动画/材质/渲染设置/物理等） |
| [EL4CTEO/blender-skills](https://github.com/EL4CTEO/blender-skills) | MIT | Blender 全管线 28 技能的分类体系（core/渲染/管线自动化/资产质检/氛围预设），本项目 3D 库的灯光预设、无头批量渲染、渲染自检等条目按其结构原创改编 |
| [MartinRapcan/blender-claude-skill](https://github.com/MartinRapcan/blender-claude-skill) | MIT | 「建场景→自动相机→渲染→自检」管线骨架与灯光预设思路（改编） |
| [ahujasid/mcp-for-blender](https://github.com/ahujasid/mcp-for-blender) | MIT | Agent 驱动 Blender 的执行通道（登记为未来 3D 预演功能的接入参考，未内置代码） |
| [afirsin/video-prompt-engine](https://github.com/afirsin/video-prompt-engine) | 未核实 | 3D CGI 五种渲染风（Pixar/写实/低多边形/黏土/等距）的分类借鉴，已改写为本项目题材技能包，未复制原文 |
| [Jakeschincariol/youtube-agent-skill](https://github.com/Jakeschincariol/youtube-agent-skill) | MIT | 钩子公式与「标题×封面配对检查」思路，标题库第二批公式按其分类原创改编 |
| master-storyboard-pipeline（foxpaw2020） | 未核实 | 灰模预演（previs）方法论借鉴：胶囊代理+机位表+预演视频作参考，本项目 3D 库的 previs 条目为原创实现，未复制原文 |
| FFmpeg 官方滤镜文档（xfade / eq / colorbalance / loudnorm） | — | `library/transitions.json`、`library/color-skills.json` 的转场与调色配方按官方滤镜参数原创编写 |

合规原则（本项目遵循）：
- MIT / CC0 内容可改编，保留出处
- CC BY 内容保留署名与链接
- 第三方创作者的 prompt 原文只拆解结构，不整段搬运
