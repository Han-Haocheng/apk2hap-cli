# 分层判据（按需加载）

每层给 准入 / 执行 / 准出 / 失败回退；只写 agent 做事必需的判据，契约原文见 ../docs/modules.md。

## 三层复刻口径（数据 / 逻辑 / 控制）
- 数据层 = 管理资源文件、数据文件等非代码文件的代码。
- 逻辑层 = 使用数据层实现各种功能的代码。
- 控制层 = 控制逻辑层各种功能执行顺序（控制）、管理各种数据实体（模型）、不断与用户交互（视图）。
- 复刻要求：数据层和逻辑层要 1:1 复刻；控制层的模型 1:1 复刻；视图位置上一致（需要重新设计）；控制在逻辑上一致。
- 判据（2026-12-03 裁定，把「1:1」可执行化，不得放宽）：
  - 数据层 / 逻辑层 1:1：逐文件、逐公开符号对照（原文件→目标文件、符号数、公开 API 签名）；缺失或多出都必须登记，不允许「功能差不多就算」。
  - 模型 1:1 复刻：字段集合与状态迁移逐条对应。UI 引用（Context / View / 观察者）搬出模型不算改模型，但搬出后必须逐条对照行为，任何行为差异按回归处理；无法 1:1 的模型登记为阻塞点上报，不由实现者擅自改写。
  - 控制在逻辑上一致：以同一输入下的状态迁移序列一致为判据，不以代码形似为判据。
  - 视图：必须也只能重新设计，功能与位置不变。验收三条：① 屏幕→区域→控件位置对照表逐格存在且可点达；② 功能区（区域）数量与归属不变；③ 同一操作产生同一状态变化。外观不参与比对。
- 控制层九类差异的逐条对照见 [references/control-differences.md](references/control-differences.md)。

## L1 分诊与范围
- 准入：有可读源码根；doctor 无 FAIL（doctor 物理属 L5c，仅作环境预检）。
- 执行：analyze-coupling --scoped / triage-boundary / assess-conversion 只出报告；extract-closure --closure-mode minimal → pack-context 出闭包与上下文包。
- 准出：verdict != low；闭包目录 + context.md；closureMode 与 closureSha256 已记录。
- 回退：verdict=low 转人工；闭包断链回 L1b 修入口或 --lang。

## L2 语义转写
- 准入：golden exit 0 且两次一致（已有 golden 先重跑比 sha256）。
- golden 契约：顶层 JSON 数组，按适配器分——jvm 规范 `[{scenario, pages:[{text}]}]`；js-ts 规范 `[{scenario, results:[{case, value}]}]`（js-ts 兼容 `pages[]` 但会打弃用警告，新案例一律用 `results`）。契约不符时 `gen-golden` exit 1 并打印期望形状与最小示例；确需纯文本用 `--allow-text`（写 `golden.txt`，js-ts 拒绝该 flag），但下游 transcribe-pack / verify-fidelity 只认 JSON 契约。
- 执行：transcribe-pack 出任务包 → 按 agentSlots 写 TS → replay → adapt-arkts --fail-on-residual。
- 准出：可运行 TS + actual.json；residuals=0（同 modules §4）。
- 回退：残留回 L2d 手修；L6a 保真差异回 L2c（带 scenario 与 DIFF，不改 golden）。

## L3 平台 API 适配
- 准入：rules/api-mapping.md 与 rules/android-equivalence.json 的 sourceSha256 一致。
- 执行：arkts-query --build/--refresh 生成；transcribe-pack 按 import/调用点匹配；arkts-query --android/--query/--rule 查证。
- 准出：命中落 mapped/manual/unmapped；manual 槽有人工处置；.ets 无遗留 Android 符号。
- 回退：符号缺失回 L3c 查证，降级 manual 并在 L3a 补映射。

## L4 UI 适配
- 准入：目标页已归入 9 模式之一，且该模式的前置组件已按契约重写。
- 执行：页面模板由 agent 按 rules/ui-arkui-patterns.md 套用；`ui-skeleton` 只对单个 Compose `.kt` 生成结构骨架与 `manualPoints`。
- 准出：manualPoints 列全；在 `mapping.md` 的 `## 人工点` 与 manualPoints 中逐条登记处置（人工义务，非准出条件）；build/lint/reach 移交 L5c/L6b。
- 回退：组件不在白名单转人工；主题/资源当前未实现，明确标注。

## L5 工程与构建
- 准入：.ets 已过 L2/L4；SDK 26.0.0/ets 与 hvigor 就位；签名材料齐。
- 执行：dependency-advisor 四档工作单 + resource-map 片段 → 人工装配 module.json5 / app.json5 / oh-package.json5 → build-hap → sign-hap → device-test。
- 准出：BUILD SUCCESSFUL；签名 HAP 可安装；device 证据齐；manual/none 全部处置。
- 回退：构建失败 explain-errors 定位回 L2d/L3；签名缺材料不绕过。

## L6 行为验证
- 准入：L2–L5 产物齐（TS / ETS / golden / actual / 工程）。
- 执行：L6a verify-fidelity + corpus；L6b diff-gate / lint-arkts / reachability-probe / check（副本用不了产品树签名材料时给 reachability-probe 加 `--strip-signing`，默认关，只剥副本 `signingConfigs`）；L6c explain-errors / docs-metrics / ai-touch / case。
- 准出：fidelity 100% 无 MISSING；lint 0 ERROR + 0 WARN 级 arkts-*；全量可达 0（`reachability-probe` 的 `arktsErrors=0` **且** `signingErrors=0`——签名/profile 类失败单列、不计入 `arktsErrors`，但残留一条 `pass` 仍为 false；`--strip-signing` 按文本匹配剥副本配置，可能误伤，`errors[]` 仍全量保留）；build 成功；证据可复算。
- 回退：fidelity 回 L2c；lint/reach 回 L2d/L3；构建回 L5c。

## X 编排与接口
- 准入：上述层产物在磁盘可用。
- 执行：port 是唯一集成器（STAGE_ORDER 见 src/orchestration/port.ts:23）；prepare 链在 port 外；case.ts 复跑案例。
- 准出：port 无 FAIL 且无 SKIP（WARN 允许）；报告 out/port-report.json 可复查。
- 回退：SKIP 补前置后重跑；不把 SKIP 当通过。
