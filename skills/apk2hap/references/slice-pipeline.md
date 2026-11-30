# 子代理切片流水线（内联派工模板）

> **两种运行形态**：发布态 `apk2hap <cmd> …`（npm 安装；`--version` 第二行是构建 sha；能否对到上游看 `--version --json` 的 `build.pushed`——本地/未推送提交可能查无此提交）；源码树开发态等价 `node cli/<cmd>.ts …`（参数不变）。本页命令默认给发布态写法。

给子代理只给技能名或要点时，它既不加载技能也会跳步；本文件把「逐步骤循环表」固化成可直接内联的派工单。判据必须替换成该切片的具体数字，回退必须落到具体动作。

## 1. 适用与不适用
- 适用：自包含、低耦合、能出 golden 的切片（纯逻辑可 `kotlinc` / `node` 本地跑）。
- 适用：闭包内无 JNI/反射/原生依赖，且当前没有别的代理正在改同一棵源码树。
- 适用：需要可复算证据（golden、fidelity、lint/reach/build 日志）的切片。
- 不适用：UI 重写（走 9 模式整页模板 + 人工，不走本流水线）。
- 不适用：反射 / JNI / 原生依赖切片（blocked 硬停，改设计或放弃）。
- 不适用：依赖其他线尚未产出模块的跨线产物（L6b 无法在本地完成）。

## 2. 派工单模板（Lead 直接内联）
```text
角色：apk2hap 切片执行者。
第一步：调用 skill 工具加载 apk2hap（name=apk2hap）；不加载就开工视为无效执行。
切片：<slice-id>
源码根：<root>
入口：<entry>
预期 autoLines：<expected-autoLines>
setupCost：<setupCost>
准入判据：autoLines ≥ <setupCost>，closureFiles ≤ 20（把上面数字替换进十步表）。
循环：严格按 references/slice-pipeline.md 十步表执行，每步回报「命令 + 原始输出摘要（≤5 行）+ 判据是否通过」。
停止：触发任一停止条件立刻停并回报，不许「先跑通再说」。
交付：证据清单逐项路径 + 十步完成状态（不得只写「已完成」）。
```

## 3. 十步循环表
| 步 | 命令 | 判据 | 回退 |
|---|---|---|---|
| ① 判栈 | `apk2hap port --src <root> --stages analyze` | exit 0；读 `out/logs/stack-gate.json` 的 `blockers` 与 `out/logs/stack/verdict.json` | exit 2/5/6 按 `references/decision-rules.md` 处置（补输入 / 交接 / 终止）；不得 `--skip-stack-gate` |
| ② 选切片 | `apk2hap triage-boundary --root <root> --closure-size --verdict out/logs/stack/verdict.json` | 按 `closureLoc` 升序取首个 ROI 达标（`autoLines ≥ setupCost` 且 `closureFiles ≤ 20`） | 无达标 → 该域转人工，不硬选低 ROI 切片 |
| ③ 抽闭包 | `apk2hap extract-closure --root <root> --entry <entry> --closure-mode minimal --out out/<slice>/closure --report out/<slice>/closure.json` | 报告 `closureMode=minimal`、`closureFiles ≤ 20`；blocked 以 ② 的 verdict 与 ⑥ 任务包为准 | 超限或含 blocked → 换入口或拆切片；不改 closure-mode 逃避 |
| ④ 写 harness | 从 `templates/kotlin-harness/Main.example.kt` 复制到 `out/<slice>/closure/Main.kt` 并补 TODO | `kotlinc` 编译通过，且 stdout 形状合 golden 契约 | 编译失败 → 只改 harness，不动闭包文件 |
| ⑤ 生成 golden | `apk2hap gen-golden --lang jvm --src out/<slice>/closure --main out/<slice>/closure/Main.kt --out out/<slice>/golden --json` | `golden.json` 为 `[{scenario,pages:[{text}]}]`，两次运行逐字节一致（exit 0） | 契约不符 → 改 harness 输出 JSON；不许用 `--allow-text` 蒙混 |
| ⑥ 转写 | `apk2hap transcribe-pack --closure out/<slice>/closure --out out/<slice>/transcription --golden out/<slice>/golden/golden.json --exclude 'Main.kt' --exclude '*Harness*' --exclude '*replay*' --json` | 报告 `harnessFiles` 已排除，`agentSlots` 与预期同量级（±20%） | 槽位膨胀 → 先查 harness 是否漏排（`--include-harness` 才会纳入） |
| ⑦ 适配 | `apk2hap adapt-arkts --src <ts-dir> --out out/<slice>/ets --ets --report out/<slice>/adapt-report.json --fail-on-residual` | exit 0，`summary.residuals=0`（harness 残留单列、不计主体） | exit 3 → 按 `residuals` 分类手修后回⑥或④；不改阈值 |
| ⑧ 行为对拍 | 先生成 `out/<slice>/actual.json`（`<case>/replay.ts` 重放），再跑 `apk2hap verify-fidelity --golden out/<slice>/golden/golden.json --actual out/<slice>/actual.json --json` | fidelity 100% 且无 MISSING（不是「大部分通过」） | 任一不一致 → 回④改 harness 或回⑥改转写；不许改 expected / golden |
| ⑨ 可编译 | `apk2hap lint-arkts --project <harmony>` / `apk2hap reachability-probe --project <harmony> --include-oh-modules`（必要时 `apk2hap build-hap --project <harmony>`） | 0 ERROR（含 WARN 级 `arkts-*`） | CMake 报 `was not found` → reach 加 `--include-oh-modules`；仍失败按 L5 依赖缺失处理，不改探针 |
| ⑩ 收口 | `apk2hap case --case <case-id> --stage all --json`；把 ③ 的 `out/<slice>/closure.json` 复制到案例目录并命名 `closure.json` | 报告 `casesSource` 必须 ≠ `codeRoot`（= `codeRoot` 说明跑的是工具自带同名案例，改用 `--cases-dir <dir>` 或绝对路径 `--case`）；stage FAIL 先读 `summary`（自带 stderr 末 3 行 + 日志绝对路径）再开 `out/logs/case-<id>-<stage>.log`；证据齐全且可复算（见第 5 节）；**案例目录必须有 `closure.json`（含 `closureMode` 与 `closureSha256`）**——progress 靠它与 `pack.source` 的闭包 sha 配对，缺了只能判 unpaired、进度统计里看不到该案例 | 缺任一证据（尤其缺 `closure.json`）→ 不许宣称完成 |

## 4. 停止条件（fail-closed）
任一触发即停并回报，不许「先跑通再说」：
- 闭包 / 任务包出现 blocked 文件或 blocked 槽（JNI、反射、原生依赖）。
- UI 文件占闭包 > 50%。
- golden 两次运行不一致（`gen-golden` exit 3）。
- fidelity < 100%（含任一 MISSING）。

## 5. 证据清单（收口时必须交回）
- closure 报告（硬要求）：`out/<slice>/closure.json`（`closureMode` / `closureSha256`）；**必须复制到案例目录并命名 `closure.json`**——progress 用它和 `pack.source` 的闭包 sha 配对，缺失即 unpaired。
- golden：`out/<slice>/golden/golden.json`（自算 sha256 一并交回）。
- 任务包：`out/<slice>/transcription/transcription-task.json`。
- adapt 报告：`out/<slice>/adapt-report.json`。
- fidelity 报告：`out/<slice>/fidelity.json`（或 `--report` 指定路径）。
- 编译日志：`out/logs/lint-arkts.log`、`out/logs/reachability-probe.log`、`out/logs/build-hap.log`。
- case 报告：`out/<slice>/case-report.json`。

## 6. 常见坑（来自真实实跑，每条一句）
- 闭包缺省曾是 package-complete：现在默认 minimal 也要显式写 `--closure-mode minimal`，别依赖默认。
- harness 会被计入转写面：默认按 basename 排除；加了 `--include-harness` 槽位会膨胀。
- `--allow-text` 只写 `golden.txt`，下游 transcribe-pack / verify-fidelity 只认 JSON 契约。
- 探针副本默认排除 oh_modules：CMake 报 `was not found` 时给 reachability-probe 加 `--include-oh-modules`。
- triage 不读 verdict 会把 rhino 当候选：必须传 `--verdict out/logs/stack/verdict.json` 做 blocked 过滤。
- 案例目录只放 golden / actual / acceptance 不够：缺 `closure.json`（closureMode + closureSha256）时 progress 判 unpaired，进度报告看不到该案例。

## 7. 参考
- 判定与门线：`references/decision-rules.md`；命令与产物：`references/commands.md`；分层判据：`references/layers.md`。
