# 常用命令表（按需加载）

参数全集见各 CLI `--help`；整体编排优先用 `port`。

| 场景 | 命令 | 关键参数 | 产物 |
|---|---|---|---|
| 环境预检 | `node cli/doctor.ts` | `--project --sdk --hvigor` | PASS/FAIL 列表、报告 |
| 编排与栈闸门 | `node cli/port.ts` | `--src <dir> --stages analyze [--stack-input <dir|apk>] [--gate-mode strict|confirm]` | `out/logs/stack-gate.{log,json}`、`out/logs/stack/verdict.json`、`out/port-report.json`、`out/logs/stack/decision-request.json`（confirm 且有决策时） |
| 栈判定（直跑不替代 port） | `node cli/detect-stack.ts` | `--root <dir>` 或 `--apk <file>` | verdict / handoff（port 内落 out/logs/stack-gate.json） |
| 分诊 / 门线 | `node cli/analyze-coupling.ts` | `--root --lang --scoped` | 报告（totalLoc / autoConvertiblePct / verdict） |
| 闭包（默认切片） | `node cli/extract-closure.ts` | `--root --entry --lang --out --report --closure-mode minimal`；`closureMode` 记口径、`closureSha256` 供 golden 复验 | `out/<case>/closure/` + `out/<case>/closure.json` |
| 闭包（可选/慎用） | 同上命令，`--closure-mode package-complete` 或 `full` | 规模大一个数量级、产物不保证可编译；仅在需要整包符号时用 | 同左，产物更大 |
| 上下文包 | `node cli/pack-context.ts` | `--closure --out --json` | context.md |
| golden | `node cli/gen-golden.ts` | `--lang --src --main --out`；顶层 JSON 数组：jvm `[{scenario, pages:[{text}]}]`、js-ts `[{scenario, results:[{case, value}]}]`（js-ts 兼容 `pages[]` 但打弃用警告，新案例用 `results`）；契约不符 exit 1 并打印期望形状与最小示例，确需纯文本用 `--allow-text`（写 `golden.txt`，js-ts 拒绝），但下游只认 JSON 契约 | golden.json（两次一致才写） |
| 转写任务包 | `node cli/transcribe-pack.ts` | `--closure --out --golden --json [--exclude <glob>]... [--include-harness]`；默认排除 harness（Main.kt / Main.java / *Harness*.kt / *Harness*.java / *replay*），避免 harness 被计入转写面（实测 slots 5→11） | transcription-task.json + prompt.md |
| 结构适配 | `node cli/adapt-arkts.ts` | `--src --out --ets --report --fail-on-residual [--exclude <glob>]... [--include-harness]` | .ets 树 + adapt-report.json |
| UI 模板替换（ui-skeleton 仅单文件骨架） | `node cli/ui-skeleton.ts` | `--src --out --json --integrate <copy>` | `.ets` + `mapping.md`（含 `## 人工点`） |
| 依赖工作单 | `node cli/dependency-advisor.ts` | `--root --out --json` | dependency-worklist.json |
| 资源片段 | `node cli/resource-map.ts` | `--project --out --json` | resource-map.json + 片段 |
| 构建 | `node cli/build-hap.ts` | `--project --mode --sdk --hvigor` | BUILD SUCCESSFUL + unsigned HAP |
| 保真 | `node cli/verify-fidelity.ts` | `--golden --actual --key --items --field` | 100% / MISSING |
| diff | `node cli/diff-gate.ts` | `--before --after --strict` | counts（typeOnly / needsReview） |
| lint | `node cli/lint-arkts.ts` | `--project --sdk --hvigor` | 0 ERROR + 0 WARN 级 |
| 可达 | `node cli/reachability-probe.ts` | `--project --src --entry --sdk --hvigor` | 全图可达 0 |
