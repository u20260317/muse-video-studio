# 03 · Agent 系统

全部 Agent 都走引擎的 `POST /v1/chat/completions`（模型 muse-spark），由 `server/agents.js` 的 `chatTagged(tag, msgs)` 统一调用（tag 用于用量统计）。系统提示词默认值在 `agents.js` 的 `*_SYS` 常量，用户可在「设置 → Agent 提示词」覆盖（存 `settings.agentPrompts`）。

## 9 个 Agent 一览

| Agent | tag | 输入 | 输出 | 关键硬规则 |
|---|---|---|---|---|
| 策划 planner | planner | 主题 + 技能库 + 经验教训 | 技能选择、结构、镜头数建议 | 参考技能历史战绩选技能 |
| 编剧 screenwriter | screenwriter | 主题 + 策划案 | 大纲、钩子、旁白/台词走向 | 3 秒钩子；结尾留悬念或落点 |
| 美术 art | art | 剧本走向 | 视觉圣经：风格、**连戏锁**、**视觉母题**、色板 | 画面禁止任何文字/字幕/水印；母题必须每镜可入画 |
| 分镜 storyboard | storyboard | 以上全部 + 参考图说明 | 镜头 JSON 数组（严格结构） | 时长 ∈ {5,6,8,10}；衔接设计（承接关系写进 SETTING）；对白只用中文普通话且与字幕逐字一致；音乐只 instrumental |
| 审片 reviewer | reviewer | 分镜 JSON | `{score, verdict, issues[]}` | 9 项检查：含衔接（#8）、语言（#9）、画面纯净；≥75 放行 |
| 提示词工程师 prompteng | prompteng | 分镜 + 经验教训 | 逐镜优化后的六段式提示词 | 保留连戏锁/母题/承接元素；语言规则同分镜 |
| 润色 polisher | polisher | 标题/文案 | 润色结果 | — |
| 剪辑 editor | editor | 项目 + 镜头信息 | editPlan：转场、字幕字号/边距、audioMode、grade、BGM 音量、封面帧、标题 | 字号/边距是**真实像素**（竖屏字号 52–64、边距 110–150）；audioMode/grade 规则见 [04](04-edit-qc.md) |
| 发布文案 pubcopy | pubcopy | 成片信息 + 平台 | 每平台标题/简介/标签 | 按平台语气与长度习惯分别写 |

## 六段式镜头公式

每镜最终提示词由六段拼成：`主体 + 动作 + 场景（SETTING，含承接说明）+ 镜头语言 + 风格前言 + Audio`。
Audio 段固定口径：`DIALOGUE in Mandarin Chinese only, no English speech` + 音乐 instrumental（中英混杂的源头治理，见 [04](04-edit-qc.md) 与 CHANGELOG v0.12.3）。

## 参考图建模

- 项目可上传参考图（人脸/产品/场景）或参考视频（自动抽首帧），存 `media/`。
- 生成时随任务提交（data URL，上限 4 张）；`agents.refNoteFor()` 把「参考图里的人物/产品必须保持一致」写进美术与分镜提示词。

## JSON 容错（改分镜相关代码必读）

上游模型返回的 JSON 经常带病（未转义引号、截断）。三层防线，都在 agents.js：

1. `repairJson()`：常见破损修复后 parse。
2. 严格重试：失败后以「只输出合法 JSON」的强约束重问一次。
3. `salvageJsonArray()`：逐个抢救顶层对象（字符串感知的括号匹配），能救几个算几个，抢救结果打 `_partial=true`。

审片门禁在 director 里位于分镜之后：先抢救、再送审，不要把顺序调换。
