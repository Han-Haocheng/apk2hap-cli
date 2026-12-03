# 操作细节与失败处置（按需加载）

> **两种运行形态**：发布态 `apk2hap <cmd> …`（npm 安装；`--version` 第二行是构建 sha；能否对到上游看 `--version --json` 的 `build.pushed`——本地/未推送提交可能查无此提交）；源码树开发态等价 `node cli/<cmd>.ts …`（参数不变）。本页命令默认给发布态写法。

本文件放正文放不下的判层、门禁、人工介入与失败处置；命令参数以各 CLI `--help` 与 [../docs/workflow.md](../../docs/workflow.md) 为准。

## Token 纪律
1. 先 doctor + 分诊，再 extract-closure（`--closure-mode minimal`）；只读闭包内文件，不读整棵源码树。
2. 转写前先 `transcribe-pack` 出任务包，只读 `prompt.md` + 本 skill；不重读源码。
3. 只读任务包 / 报告 / DIFF / `out/port-report.json`；完整日志落 `out/logs/`，按需 grep。
4. 错误定位用 `explain-errors`；只看 `residuals` / `needs-review` / `manual`。
5. L1a analyze 与 L2–L6 的机械段用 `port`，不手工串命令；语义转写一次一个模块。

## 第 0 步：判栈与交接
- `port` 内置 fail-closed 栈判定：默认 `--src`，`--stack-input <dir|apk>` 覆盖；只有 0 进入九阶段；1/2/5/6 原样透出，后续阶段不跑。
- 判定 5：不要在 `port` 里硬转，按打印的 route 与 handoff 包路径去用对应工具链；执行前读完 `handoff.json` 全部 limits（port 摘要只打印前 3 条，见 `apk2hap-cli/docs/contracts/handoff-pack.md` §2.4）。
- 判定 6：明确终止，不写代码、不试图绕过。
- 判定 2：补 `--src` / `--stack-input` 或人工确认候选路线；打印含 requiresHuman 与 candidates，不得绕过。
- 放行时 stdout 摘要打印「栈判定通过：route=…（kind=…，confidence=…）」；报告 JSON 的 `stackGate` 字段与 `out/logs/stack-gate.{log,json}` 是判定证据。
- **exit 0 不等于无阻塞**：部分模块 blocked 仍取 0；0 时也必须读 `out/logs/stack-gate.json` 的 `blockers` 与 `out/logs/stack/verdict.json`，逐条登记并交代后续处置；5/6 同理（`../docs/contracts/gate-exit-codes.md` §2.3）。
- 判定必须经 `port` 并落 `out/logs/stack-gate.json`；不要单跑 `detect-stack` 当层位证据。
- `--skip-stack-gate` 仅用于调试（stderr 与摘要都会提示已跳过）；常规流程不得使用。

## 当前在哪一层
先看产物在不在，再看门禁过没过；产物缺失就是没进层，不按时间顺序猜。

| 手上的状态 | 层 / 子模块 | 判定依据 |
|---|---|---|
| 栈判定未做 | 第 0 步 | 摘要无「栈判定通过」，或无 `out/logs/stack-gate.json` |
| 环境就绪未知 | 任意层之前（doctor 物理属 L5c，仅作环境预检） | `doctor --json` 有 FAIL 就先修 |
| 只有 Android 源码，无闭包 | L1a | 无分诊报告、无 `closure` |
| 有闭包，无上下文包 | L1b | `context.md` 缺失 |
| 有上下文包，无 golden | L2a | `golden.json` 缺失，或 `gen-golden` 非 0 |
| 有 golden，无任务包 | L2b | `transcription-task.json` 缺失 |
| 任务包已出，`agentSlots` 未写 | L2c | TS 未落盘、`actual.json` 缺失 |
| TS 已齐，`.ets` 未产或残余 >0 | L2d | adapt 报告的 `residuals` 非空 |
| 编译报 Android API 未替换 | L3 | mapping 未命中，或 `blocked` 槽位在列 |
| 编译过但界面是空壳 | L4 | `mapping.md` 里 `manualPoints` 非空 |
| 构建 / 签名 / 装机未过 | L5 | 无 `BUILD SUCCESSFUL`、无签名 HAP、无 device 报告 |
| 门禁全绿但没有等价证据 | L6a | `verify-fidelity` 未跑或非 100% |

## 三道门禁
| 门禁 | 通过条件 | 不通过退回 |
|---|---|---|
| 保真（L6a） | 100%，逐项全等，MISSING 也算 FAIL | 回 L2c，按 DIFF 定位，禁止改 golden |
| ArkTS（L6b） | lint 0 + 全量可达 0，**含 WARN 级 `arkts-*`** | `explain-errors` 后回 L2d / L3，禁止改语义 |
| 构建（L5c） | `BUILD SUCCESSFUL` + 可安装 | 回 L5c，查 `rules/pitfalls.md` |

## case 语料来源、摘要与失败定位

**`--case` 解析顺序**（第一个含 `case.json` 的胜出）：绝对路径（缺 `case.json` 就点名该路径报错，不回落同名 id）→ `--cases-dir <dir>` / `$APK2HAP_CASES_DIR` 下的 `<dir>/<value>` → `<cwd>/cases/<value>` → `<cwd>/<value>` → 兜底工具自带 `<codeRoot>/cases/<value>`（命中必须往 stderr 提示，绝不静默换源）；全未命中 exit 2，stderr 列出全部尝试路径并提示 `--list` / `--cases-dir`。
- 报告顶层有 `casesSource`（`explicit|cases-dir|cwd|codeRoot`）与 `caseDir`。
- **门禁必须断言 `casesSource !== 'codeRoot'`**：`codeRoot` 说明跑的是工具自带同名案例，红绿都不可信。判据：`apk2hap case --case <id> --stage all --json | jq -r .casesSource` 的输出不是 `codeRoot`。
- **stage argv 里的 `cases/…`**：按语料根解析（语料根 = `--cases-dir`/env，否则由案例目录推导 `<root>/cases/<id>` → `<root>/cases`），先 `<casesDir>/<rest>`、再兜底 `<codeRoot>/<item>`；两者都不存在则该 stage FAIL，`summary` 列出四种基准（cwd / `--case` 目录 / casesDir / codeRoot），不静默换成工具自带那份。

**`case --digest`（门禁缓存键）**：`apk2hap case --case <id> --digest --json` → `{"caseId","caseDir","casesSource","caseSha","caseFileCount","toolSha","toolVersion","digest"}`；只算摘要，不执行任何 stage、不写 `out/`、不解析 refs/sdk/hvigor。
- `caseSha`：`caseDir` 下条目按相对路径排序，流式 `sha256(relpath\0sha256(content))`，排除 `out/`、`.git/`、`node_modules/`；软链按 `relpath\0link\0target` 参与、不跟随目标（只改目标内容不改 `caseSha`，删掉软链才变）。
- `toolSha`：`dist/build-info.json` 的 gitSha；源码树无该文件时为 `source`。
- `digest = sha256("case:<caseSha>\ntool:<toolSha>\nversion:<toolVersion>")`，无时间戳、无绝对路径，可由三个字段复算。
- 判据：同一 case 连跑两次 `--digest` 输出逐字一致；跑完 `out/` 不得新增。

**外部前置（refs / sdk / hvigor）解析顺序**（issue #26：包内不再有任何内置绝对路径）：显式 `--refs/--sdk/--hvigor` → manifest 指定的 env（默认 `$ARKTS_PORT_CASE_REFS` / `$OHOS_BASE_SDK_HOME` / `$HVIGOR_HOME`）→ 从 cwd 向上按 `<dir>/.ohos-sdk/linux`、`<dir>/.ohos-tools/node_modules` 推导 → 再用解析到的 SDK 推 hvigor（`<sdk>/hvigor`、`<sdk>/toolchains/hvigor`、SDK 同级 `.ohos-tools/node_modules`）→ 空。显式参数或 env 一旦给出就不回退：指错了要报出来，不能悄悄换用别的目录。
- **解析不到不许静默降级**：缺 hvigor/SDK 的 SKIP，`summary` 与报告 `skipReason` 必须写成「缺哪个 + 已尝试哪些候选（来源=路径）+ 用哪个 flag/env 补」，如 `SKIP：缺少 hvigor：--hvigor / $HVIGOR_HOME 均未给出可用目录；已尝试：cwd 向上 .ohos-tools/node_modules=<abs> → …；用 --hvigor <dir> 或设 HVIGOR_HOME=<dir>`；非 optional stage 仍 exit 3，`--list --json` 的 `reason` 同一口径。
- 判据：在一台没有 hvigor 的机器上跑 `apk2hap case --case <id> --list --json | jq -r '.cases[] | select(.ready|not) | .reason'`，应看到具体候选路径，而不是一句「缺少 hvigor」。

**失败定位顺序**：stage FAIL 的 `summary` 已带「stderr 末 3 行」与「日志绝对路径」（格式 `…；stderr：<末 3 行>；日志：<绝对路径>`，总长 ≤200 字符，超长先截 stderr 再截路径尾部）。排查顺序是：读 `summary` → 直接打开它给的日志（`out/logs/case-<id>-<stage>.log`）→ 再看该 stage 的 `reportPath`；不要从 `exit 1：<栈首帧>` 猜原因。

**`case --dry-run`（`--explain` 是等价别名）：只解析不执行**

`apk2hap case --case <id> [--stage …] [--cases-dir …] [--refs/--sdk/--hvigor …] --dry-run [--json]` 打印真实执行**将要 spawn 的完整命令**，零子进程、零 `out/` 写入（不建 `out/logs`）、零报告落盘：逐 stage 的解析后 `argv`（工具脚本已按源码树 `cli/*.ts` → 安装形态 `dist/cli/*.js` 命中其一，`cases/…` 已按语料根解析，`out/…` 已按 cwd 绝对化）、子进程 `cwd`、注入的 env（`ARKTS_PORT_CASE_REFS` 等）、`logPath` / `stdoutFile` / `reportPath` / `expectExit`，以及命中的 `caseDir` / `caseAttempts` / `casesSource`、`refs` / `sdk` / `hvigor` 的 `path` + `source` + `attempts` + `note`、`warnings`、`counts{run,skip,fail}`、`wouldFail`、`exitCode`；会 `SKIP`（外部前置缺失/占位符未解析）或 `FAIL`（脚本或 `cases/…` 解析失败）的 stage 带 `skipReason` / `failReason`，不留给调用方猜。

- **同一套解析**：`--dry-run` 与真实执行调同一个 `planStages` / `planRunnerInvocations`，argv 拼装、`cases/…` 基准、`SKIP`/`FAIL` 判据只有一份实现——dry-run 说能跑、真跑另一条路这种漂移在结构上不成立。
- **`--json` 字段是固定集合**（`tests/case-dry-run.test.ts` 逐键断言）：`dryRun` / `explain` / `case` / `title` / `lang` / `mode` / `requested` / `cwd` / `codeRoot` / `caseDir` / `casesSource` / `casesDir` / `caseAttempts` / `external{refs,sdk,hvigor}` / `env` / `stages[]` / `counts` / `warnings` / `wouldFail` / `exitCode`。少字段等于让消费方另写一套解析去猜，所以不做「按需裁剪」。人类可读输出固定 ≤15 行：超限只截 stage 明细（末行换成「…还有 N 个 stage 未列出」），`WARN` 与「结果: … → exit N」永远保留在末尾。
- **退出码与真实执行同码，唯一例外是非 optional 阶段的 SKIP**：`0` = 全部可解析（`RUN` 与 `SKIP` 都算可解析）；`1` = 至少一个 stage 会因解析失败 `FAIL`（原因点名脚本/路径与已尝试的候选）；`2` = 用法错误（未知参数、缺 `--case`）。例外：真实执行里「非 optional 阶段因外部前置缺失 SKIP」是 `exit 3`，而干跑根本不执行、判不出 SKIP 状态，只按可解析性给 0/1 —— 所以别把 dry-run 的 `0` 当成「真跑也会 0」。与 `--digest` 同给时 `--digest` 先短路，dry-run 不生效。`--explain` 只把报告里的 `explain` 记为 `true`（记录触发方式），其余与 `--dry-run` 逐字段一致。
- **判据**：同一 case 的 `--dry-run` 报出的 `argv`，必须与该 stage 真实执行日志首行 `# 命令:` 逐项一致（`tests/case-dry-run.test.ts` 的 ①② 就钉这条：会写标记的 stage 在 dry-run 下不落标记，且 `cli/*.ts` 与 `dist/cli/*.js` 两种形态都与真实执行同路径）。
- **已知边界（别把 dry-run 当保真预言机）**：① 它只跑「解析」这一段，不预演执行——真实 exit code、`expect.report` 对拍、超时、`stdoutFile`/`reportPath` 里会写出什么都不在其中；② **runner 模式只能预判「argv 里的脚本文件不存在」**（`failReason: runner 脚本不存在：…`），runner 自己以非 0 退出或 `pass=false` 只有在真实执行之后才知道；③ `env.PATH` 是计划期本进程的 `PATH`（子进程继承它，除非案例脚本自己改），不是子进程再拼出来的那份；④ 外部前置只在「目录是否存在」这一层判断，装得残缺的 SDK/hvigor 仍显示已解析。
## 必须人介入的点（给产物名与位置）
| 介入点 | 产物名与位置 | 判定 |
|---|---|---|
| 切片做不做 | `triage --closure-size` 的 ROI | `autoLines < setupCost` 或 `closureFiles > 20` 则人工 |
| 场景设计 / harness | `cases/<case>/harness/`、`<out>/Main.kt` | `gen-golden` exit 0 两次一致 |
| 语义转写 | `out/transcription/transcription-task.json` 的 `agentSlots` | fidelity 100%，`blocked` 未动 |
| 边界 stub | `--manual-extractions` JSON | golden 可编译 |
| 残留与 needs-review | `out/logs/adapt-report.json`、diff 报告 | `residuals=0` 或已记录例外 |
| UI 整页模板替换（先组件后模板） | 9 模式整页模板 + `ui-skeleton` 的 `<Name>.ets` 与 `manualPoints` | `lint`/`reach`/`build` 绿；行为与像素不承诺 |
| 依赖与资源 | `dependency-worklist.json`、`resource-map.json` 的 `manual[]` | 无未处置项 |
| 签名材料与装机 | AGC profile、keystore、cert | `sign-hap` exit 0，device 证据齐 |

## 常见失败处置
| 症状 | 原因 | 处置 |
|---|---|---|
| `port` 报 SKIP | 缺前置 flag，阶段没跑 | 补参数；SKIP 仍 exit 1，不算过 |
| SDK layout incomplete | `--sdk` 不是含 `26.0.0/ets` 的根 | 指向正确 SDK 根 |
| adapt FAIL: scan of 0 files | `--adapt-src` 指向了 Kotlin/Java | 指向 TS 转录目录 |
| adapt exit 3 | codemod 留下不处理的结构 | 手修 residual；`--allow-residuals` 只作记录例外 |
| `gen-golden` exit 3 | 两次运行输出不同 | 去掉时间戳 / 随机 / 绝对路径 / 不稳定排序 |
| `gen-golden` exit 4 | 没有 harness | 先写 `Main.kt` 或 `harness.mjs` 再重跑 |
| fidelity 有 MISSING | replay 没覆盖某 scenario | 补 replay 场景，不改 golden |
| lint/reach 0 ERROR 但 WARN | WARN 级 `arkts-*` 也算违规 | 按 `explain-errors` 给的规则修 |
| 第二次 lint 突然 PASS | hvigor 复用了缓存 | 门禁用干净构建，禁用 `--no-clean` |
| `lint-arkts` 0 ERROR 却是绿牌 | 判据只来自构建日志，不在编译图内的孤儿 `.ets` 从不参与编译（issue #16 的覆盖盲区） | 看 JSON 的 `uncheckedFiles` / `coverageMethod`：非空就说明这批文件**没被检查**，接入口径改用 `reachability-probe`（`arktsErrors===0` 且 `hvigorExitCode===0`） |
| `lint-arkts` 0 ERROR 却是绿牌 | 判据只来自构建日志，不在编译图内的孤儿 `.ets` 从不参与编译（issue #16 覆盖盲区） | 看 JSON 的 `uncheckedFiles` / `coverageMethod`：非空就说明这批文件**没被检查**，接入口径改用 `reachability-probe`（`arktsErrors===0` 且 `hvigorExitCode===0`） |
| 装机 9568320 / 9568257 / 9568258 | 未签名 / profile 不受信 / deviceTypes 不配 | 签名、换 AGC profile、对齐 deviceTypes |
| `sign-hap` exit 2 | 缺 hap-sign-tool.jar 或 java | 显式补 `--tool` 与 `--java`（JDK 17+） |
| `port` 报 INCOMPLETE | 至少一个 SKIP、没有 FAIL | 补齐 SKIP 的前置，不能当验收 |
| `ui-skeleton` 报找不到组件 | 非单文件或无可映射 `@Composable` | 转人工重写，不扩白名单 |
| 任务包仍有 `blocked` | 等价符号缺失 | 回 L3 补映射，或人工实现并登记 |
| `--stages device` 但无 `--device` | device 是 opt-in 阶段 | 加 `--device <ip:port>` 或去掉该 stage |
| `--signed-hap` 无 `--bundle` | 安装/启动输入不全 | 补 `--bundle`，且需同时给 `--device` |
| 门禁判绿/判红但跑的是工具自带案例 | `--case` 落到 `codeRoot` 兜底 | 看报告 `casesSource`；用 `--cases-dir <dir>` 或 `--case <绝对路径>`，并把 `casesSource !== 'codeRoot'` 写进门禁 |
| stage 报「stage 路径无法解析」 | argv 里的 `cases/…` 在语料根与 `codeRoot` 下都不存在 | 看 `summary` 的四候选；补 `--cases-dir`，或把案例放进 `<cwd>/cases/<id>` |
| `reachability-probe` 全树探太慢（改 1–3 个文件也要整棵编） | 探针默认把 `--src` 下全部 `.ets` 拉进可达图 | 用 `--files a.ets,b.ets`（相对 `--project`，也接受相对 `--src`；逗号分隔或重复给）只探这些文件与其 import 闭包；报告用 `probeFiles` / `skippedFiles` 核对这次探的是哪几个，写错文件名会 exit 2 并给相近名 |
| 旧命令带 `--product-tree` 直接 exit 2（issue #6） | 该参数已移除，`--help` 末尾只有「已移除/改名参数」表 | 按报错提示改口径：`--include-oh-modules`（连 oh_modules 一起复制）配合 `--strip-signing`（剥副本 `signingConfigs`） |
| 报告里 `injectedFiles` 是数字，核对不了注入面（issue #7） | 数字是向后兼容字段，列表另有字段 | 看 `injectedList`（注入进副本的 .ets 清单，工程相对路径；>2000 条截断并置 `injectedTruncated=true`）与 `injectedCount` |
| reach 报签名 / profile 类失败 | 探针副本用不了产品树的签名材料（临时目录里 `.p7b` 不可用） | 加 `--strip-signing` 剥副本 `signingConfigs`；未开时这类失败进 `signingErrors`（不进 `arktsErrors`，但 `pass` 仍 false），`errors[]` 全量保留 |
| `ui-check --cold` 报「实例不存在」 | `--cold` 只 `Emulator -start` 既有实例，**不创建**；输出命中「is not found / Please create the device」即 fail-fast exit 2，报告 `cold.message` 直接给出 `Emulator -create` 命令 | 在 SDK 根下建实例：`Emulator -create <name> -deviceType phone -osVersion "HarmonyOS 7.0.0(26.0.0)" -imageRoot /opt/deveco-sdk`；实例目录必须在 `<SDK 根>/<name>`，见「`ui-check --cold` 的边界」 |
| `ui-check --cold` 启动失败却没报清楚原因 | 子进程非 0 退出或被信号 → fail-fast exit 3，`cold.message` 带原始输出与退出码；只有退出码 0（守护化形态）才退回轮询 | 先手工 `Emulator -start <name> -noWindow -hdcPort <port>` 确认能起，再跑 `--cold`；要缩短轮询上限用 `APK2HAP_UI_CHECK_COLD_TIMEOUT_MS` |

## 新案例落盘清单
0. 判栈与环境：`apk2hap port --src <project> --stages analyze` 必须 exit 0（摘要含「栈判定通过」）；`doctor --json` 无 FAIL（doctor 物理属 L5c，仅作环境预检）；2 / 5 / 6 按「第 0 步」处置，其余步骤只在判定为 0 后执行；入口清单以 `ls cli` 实测为准。
1. 分诊：`apk2hap analyze-coupling --root <project> --lang <id> --scoped --json`；低 API 再跑 `triage-boundary`。
2. 闭包：`apk2hap extract-closure --root <project> --entry <file> --lang <id> --out out/<case>/closure --report out/<case>/closure.json --closure-mode minimal --json`（`--out` 在 `--root` 外，或落在 `--root` 内的安全子目录）。
3. 上下文：`apk2hap pack-context --closure out/<case>/closure --out out/<case>/context.md --json`。
4. harness 与 golden：`apk2hap gen-golden --lang <id> --main cases/<case>/harness/<name>.mjs --out out/<case>/golden`（jvm 加 `--src`）。
5. 任务包与转写：`apk2hap transcribe-pack --closure out/<case>/closure --out out/<case>/transcription --golden out/<case>/golden/golden.json --json`，按 `agentSlots` 写 TS。
6. replay 与保真：`cases/<case>/replay.ts > out/<case>/actual.json`，`verify-fidelity` 必须 100%。
7. adapt 与 diff：`apk2hap adapt-arkts --src <L2c 产出的 TS 目录> --out out/<case>/adapt --ets --report out/logs/adapt-report.json --fail-on-residual`；`apk2hap diff-gate --before <同一 TS 目录> --after out/<case>/adapt --json`；`residuals` 归零。
8. 工程门禁：`lint-arkts` + `reachability-probe`（或 `check`）0 ERROR / 0 WARN，`build-hap` 成功；`lint-arkts` 报告里的 `uncheckedFiles` 必须为空（非空 = 有孤儿 `.ets` 没被检查，0 ERROR 不构成覆盖证据）。
8. 工程门禁：`lint-arkts` + `reachability-probe`（或 `check`）0 ERROR / 0 WARN，`build-hap` 成功；`lint-arkts` 报告的 `uncheckedFiles` 必须为空（非空 = 有孤儿 `.ets` 没被检查，0 ERROR 不构成覆盖证据）。
9. 落盘：`cases/<case>/README.md` 写范围 / 命令 / 期望数字 / sha256 + `harness/` + `replay.*` + `golden.json`；外部证据用 `stage-case`，日志进 `out/`（gitignored）。

## 其余 CLI 入口
- API 查询：`apk2hap arkts-query --android <api>`、`--query <text>`、`--rule <id>`、`--build` / `--refresh`、`--index <dir>`。
- 边界与占比：`triage-boundary`、`assess-conversion`；语言支持用 `analyze-coupling --list-langs`，适配器契约见 `adapters/README.md`。
- UI：整页走 9 模式模板（覆盖 96.1%），顺序是先按 `rules/ui-component-contracts.md` 重写 Top50 组件、再按 `rules/ui-arkui-patterns.md` 套页面模板、最后补逻辑行；`ui-skeleton` 只做单文件结构骨架与 `manualPoints`；主题 / 资源 / 图标 / Sheet / Dialog / 动画 / 手势仍零实现，需人工补。
- 依赖与资源：`dependency-advisor` 四档工作单（auto / partial / manual / none）；`resource-map` 出 manifest 片段与 string/color JSON。
- 构建签名装机：`doctor` → `build-hap` → `sign-hap` → `device-test`；签名参数见 `apk2hap sign-hap --help`，`--install` / `--launch` 可直连设备；release 与 debug 不共用一个 HAP。
- 证据与审计：`explain-errors`、`docs-metrics`、`ai-touch`、`case`、`corpus`、`check`。
- 发布回归：`node scripts/acceptance.mjs --refs <refs> [--sdk <p> --hvigor <p>]` 对阶段产物与 sha256 做硬断言；外部证据用 `node scripts/stage-case.mjs --check` 校验 sha256。
- 集成器：`port` 只跑九阶段（`STAGE_ORDER` 见 `src/orchestration/port.ts:23`）；prepare 链（triage / boundary / assess / closure / context / golden）在它外面；`case.ts` 按 stage 复跑。

## `ui-check --cold` 的边界（issue #10）
- 只做一件事：`Emulator -start <name> -noWindow -hdcPort <port>`（`src/device/ui-check.ts:853` 的 `coldStart`），**不创建实例**。子进程退出后有 fail-fast 三档：输出命中 `is not found|Please create the device` → exit 2（前置缺失，`cold.message` 直接给 `Emulator -create` 命令）；非 0 退出或被信号 → exit 3（`cold.message` 带退出码与原始输出）；退出码 0（守护化形态）→ 才退回轮询，走满 `COLD_BOOT_TIMEOUT_MS = 180000`（`src/device/ui-check.ts:55`）后报「等待实例可 dump 超时」。（fail-fast 落地前这里会空转满超时：实测 182929ms 返回、rc=3；现已不再如此。）
- `ui-check --help` 现已与实现一致：`--cold` 写作「启动已存在的实例…（不创建）」，并注明「实例不存在会立即失败并给出 `Emulator -create` 命令，不空转到超时」（USAGE 的 `src/device/ui-check.ts:98`–`:99`）。旧帮助里「先以 `-start` 建实例」的措辞已随 fail-fast 一并改掉。
- 实例必须在模拟器默认实例根：本机是 `/opt/deveco-sdk/<name>`（与 `Emulator` 二进制同在 SDK 根，且把二进制复制到别处后默认根仍是它）。用 `-instancePath <dir>` 建到别处后，`-start <name>` 找不到，报 `"<name>" is not found. Please create the device(folder): "/opt/deveco-sdk/<name>"`。
- `-imageRoot` 是「含 `system-image/` 的 SDK 根」，不是实例目录；指到没有镜像的目录报 `Cannot find image`。默认实例根不可写时 `-create` 报 `Failed to create device directory`。
- 冷启动到首次可 dump 实测约 72s；找不到 `Emulator` 时设 `$DEVECO_EMULATOR` 指向它（`resolveEmulatorPath` 也试 `$OHOS_BASE_SDK_HOME/emulator` 与 `/opt/deveco-sdk/emulator`）。
- 验证状态（issue #10）：**已验证失败路径**——`tests/ui-check.test.ts:577–609`（假 Emulator 报缺实例 → exit 2、5s 内 fail-fast、`cold.message` 给出可执行的 `Emulator -create`）与 `:611–632`（启动即崩 → exit 3、不误给 `-create`）；`:634+` 覆盖「实例在跑但 dump 始终为空」仍按超时 exit 3。**未验证**的是宿主上一次真实 `--cold` 的 exit 0：沙箱里 `/opt/deveco-sdk` 与 `~/.Huawei` 只读（`mkdir` 报「只读文件系统」），前置是「能写 `/opt/deveco-sdk` 实例根 + 能起第二个实例」，故未闭环，需在有写权限的宿主上跑一次并回填。
- 手工验收序列（实例名与端口都和在跑的 `Pura 90 Pro` / `127.0.0.1:5555` 错开）：

```bash
Emulator -create ui_cold_verify -deviceType phone -osVersion "HarmonyOS 7.0.0(26.0.0)" -imageRoot /opt/deveco-sdk
apk2hap ui-check --cold --emulator-instance ui_cold_verify --target 127.0.0.1:12778 \
  --bundle com.huawei.hmos.settings --snapshots /tmp/uicold --json
Emulator -stop ui_cold_verify
Emulator -delete ui_cold_verify -force
hdc list targets                      # 只应剩 127.0.0.1:5555
Emulator -list                        # 只应剩 "Pura 90 Pro"
```

预期（**未验证，待回填**；前置：宿主能写 `/opt/deveco-sdk` 实例根，且能起第二个实例不冲突 `127.0.0.1:5555`）：rc=0，报告 `cold.ok=true`、`instance=ui_cold_verify`、`port=12778`、`health.ok=true`，routes 全 PASS，快照落在 `--snapshots` 目录，`out/logs/ui-check.log` 有完整命令表。
