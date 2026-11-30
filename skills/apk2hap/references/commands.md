# 常用命令表（按需加载）

> **两种运行形态**：发布态 `apk2hap <cmd> …`（npm 安装；`--version` 第二行是构建 sha；能否对到上游看 `--version --json` 的 `build.pushed`——本地/未推送提交可能查无此提交）；源码树开发态等价 `node cli/<cmd>.ts …`（参数不变）。本页命令默认给发布态写法。

## 安装 / 升级 / 版本自检

| 步骤 | 命令 | 判据 |
|---|---|---|
| 打包 | `npm pack --pack-destination /tmp` | rc=0，`ls /tmp/apk2hap-cli-*.tgz` 有产物 |
| 安装 / 升级 | `npm i -g --prefix "$HOME/.local" /tmp/apk2hap-cli-*.tgz` | `command -v apk2hap` 指向 `$HOME/.local/bin/apk2hap` |
| 版本 | `apk2hap --version` | rc=0；首行 `apk2hap-cli <ver> (<包根>)`，次行 `build <12 位 sha>`（工作树有改动时带「（工作树有改动）」；源码树无 `dist/build-info.json` 时为 `build source（未构建）`） |
| 安装形态自检 | `node apk2hap-cli/scripts/pack-install-check.mjs`（仓库根跑；包根等价 `node scripts/pack-install-check.mjs`，需在仓库内执行） | 全 PASS：`--list` 条目数与源码树一致、三个 `--help` rc=0、无「用途尚未登记」兜底描述、真实 case 两阶段 PASS、`--version` 次行是 `build <sha>` 而非 `source`、安装目录内无 `out/` |

- **产物基准**：只读数据（`cases/`、`rules/`、`templates/`、`adapters/`、`skills/`）随代码包；运行产物与日志一律落**调用者 cwd**（`out/`、默认报告），stages 与 runner 两种模式一致；安装目录不得被写。
- 发布包必须带 `dist/build-info.json`：缺了次行退化成 `build source（未构建）`，无法对提交（`pack-install-check.mjs` 第 5 条断言拦这个）。
- 次行三种形态由 `tests/case-resolution.test.ts:217-234` 钉死（`build <sha>` / `build source（未构建）` / `unknown`，可带「（工作树有改动）」）；`dist/build-info.json` 的 gitSha 由 `tests/dist-build.test.ts` 与 `git rev-parse` 对齐（读不到时允许 `unknown`）。；issue #35 起 build-info 另带 `gitBranch`/`commitDate`/`pushed`：`--version --json` 与 `doctor` 的 `build` 段同源，`pushed=false` 时 `--version` 追加一行「可能在仓历史里查无此提交」提示（`pushed` 为 `null` 表示浅克隆等无法判定，不猜）。

参数全集见各 CLI `--help`；整体编排优先用 `port`。

| 场景 | 命令 | 关键参数 | 产物 |
|---|---|---|---|
| 环境预检 | `apk2hap doctor` | `--project --sdk --hvigor` | PASS/FAIL 列表、报告 |
| 编排与栈闸门 | `apk2hap port` | `--src <dir> --stages analyze [--stack-input <dir|apk>] [--gate-mode strict|confirm]` | `out/logs/stack-gate.{log,json}`、`out/logs/stack/verdict.json`、`out/port-report.json`、`out/logs/stack/decision-request.json`（confirm 且有决策时） |
| 栈判定（直跑不替代 port） | `apk2hap detect-stack` | `--root <dir>` 或 `--apk <file>` | verdict / handoff（port 内落 out/logs/stack-gate.json） |
| 分诊 / 门线 | `apk2hap analyze-coupling` | `--root --lang --scoped` | 报告（totalLoc / autoConvertiblePct / verdict） |
| 闭包（默认切片） | `apk2hap extract-closure` | `--root --entry --lang --out --report --closure-mode minimal`；`closureMode` 记口径、`closureSha256` 供 golden 复验 | `out/<case>/closure/` + `out/<case>/closure.json` |
| 闭包（可选/慎用） | 同上命令，`--closure-mode package-complete` 或 `full` | 规模大一个数量级、产物不保证可编译；仅在需要整包符号时用 | 同左，产物更大 |
| 上下文包 | `apk2hap pack-context` | `--closure --out --json` | context.md |
| golden | `apk2hap gen-golden` | `--lang --src --main --out`；顶层 JSON 数组：jvm `[{scenario, pages:[{text}]}]`、js-ts `[{scenario, results:[{case, value}]}]`（js-ts 兼容 `pages[]` 但打弃用警告，新案例用 `results`）；契约不符 exit 1 并打印期望形状与最小示例，确需纯文本用 `--allow-text`（写 `golden.txt`，js-ts 拒绝），但下游只认 JSON 契约 | golden.json（两次一致才写） |
| 转写任务包 | `apk2hap transcribe-pack` | `--closure --out --golden --json [--exclude <glob>]... [--include-harness]`；默认排除 harness（Main.kt / Main.java / *Harness*.kt / *Harness*.java / *replay*），避免 harness 被计入转写面（实测 slots 5→11） | transcription-task.json + prompt.md |
| 结构适配 | `apk2hap adapt-arkts` | `--src --out --ets --report --fail-on-residual [--exclude <glob>]... [--include-harness]` | .ets 树 + adapt-report.json |
| UI 模板替换（ui-skeleton 仅单文件骨架） | `apk2hap ui-skeleton` | `--src --out --json --integrate <copy>` | `.ets` + `mapping.md`（含 `## 人工点`） |
| 依赖工作单 | `apk2hap dependency-advisor` | `--root --out --json` | dependency-worklist.json |
| 资源片段 | `apk2hap resource-map` | `--project --out --json` | resource-map.json + 片段 |
| 构建 | `apk2hap build-hap` | `--project --mode --sdk --hvigor` | BUILD SUCCESSFUL + unsigned HAP |
| 保真 | `apk2hap verify-fidelity` | `--golden --actual --key --items --field` | 100% / MISSING |
| diff | `apk2hap diff-gate` | `--before --after --strict` | counts（typeOnly / needsReview） |
| lint | `apk2hap lint-arkts` | `--project --sdk --hvigor` | 0 ERROR + 0 WARN 级 |
| 可达 | `apk2hap reachability-probe` | `--project --src --entry --sdk --hvigor [--include-oh-modules] [--strip-signing]` | 全图可达 0；`arktsErrors` 与 `signingErrors` 分列 |
| 案例语料 | `apk2hap case` | `--case <id|dir> [--cases-dir <dir>] [--list] [--stage all|<名>[,<名>…]] [--digest] [--json] [--continue] [--timeout <ms>]` | `out/case-report.json`（顶层 `casesSource`/`caseDir` + 逐 stage PASS/FAIL/SKIP）；`--digest` 只输出摘要 JSON，不跑 stage、不写 `out/` |

## 其余子命令（`--list` 全量补齐 16 条）

| 场景 | 命令 | 关键参数 | 产物 |
|---|---|---|---|
| AI 介入面 | `apk2hap ai-touch` | `--transcription <task.json>`（可重复）`--deps <worklist.json>` `--resource <report.json>` `--ui <mapping.json>` `--out <dir> --json --md` | `ai-touch.json` + `ai-touch.md`：deterministic / agent / blocked 行数 + aiSlotCount / aiCallsEstimate；缺输入只 warning、不编造 |
| ArkTS 高置信修复 | `apk2hap arkts-fix` | `--src <adapt 产物> --out <目录> --dry-run --no-obj-type-alias --report <path> --json` | 修复后的 `.ets` 副本 + 逐规则命中数；只改输出副本、非目标代码不动，命中为 0 也算成功 |
| API / 规则本地查询 | `apk2hap arkts-query` | `--sdk <dir> --index <dir> --query <text> --kind <api / rule / android / platform / all> --module <m> --android <api> --rule <id> --limit <n> --json --report <path>` | `out/arkts-index`（缺失时自动 build）+ stdout JSON；不联网 |
| 四类转换占比 | `apk2hap assess-conversion` | `--root <dir> --lang jvm --profile <broad / conservative> --production-only --scoped --json --md --out <dir>` | `out/conversion-share/` + 报告；rc=0 且 unclassified=0、合计=100、conservative 与 analyze 对齐 |
| 大常量外置扫描 | `apk2hap big-const` | `--root <dir> --threshold 65536 --ext ts,ets --limit <n> --out <dir> --loader-template --json --md` | 大数组 / 大对象 / 大字符串清单（只扫不改写，estimatedHapBytes 为近似上界） |
| 一条命令构建+可达 | `apk2hap check` | `--project <dir> --sdk <path> --hvigor <path> --src <rel> --entry <rel> --timeout <ms> --json --report <path>` | 未编译清单；rc=0=PASS、1=FAIL（构建/探针失败或超时）、2=用法/前置缺失（`--report` 不得落在 `--project` 内） |
| 语料抽样 / 过滤 / 分歧 | `apk2hap corpus` | 子命令 `sample` / `filter` / `diff`；`--input <file> --n <n> --seed <s> --strategy <random / head / tail / stratified> --key <field>`、`--where <field=value>` 或 `<field~substr>`（可重复 AND）、`--a <jsonl> --b <jsonl> --fields a,b --format jsonl / json --out <path> --json / --md` | 确定性抽样 / 过滤结果 / same-diff-onlyA-onlyB 报告；rc=1 表示 diff 有差异 |
| 真机检查 / 安装 / 启动 | `apk2hap device-test` | `--target <ip:port> --check --hap <path> --install --bundle <name> --ability <name> --screenshot <path> --hilog-filter <re> --timeout <ms> --hdc <path> --json --report <path> --log <path>` | check / install / launch / hilog / 截图结果；install 失败按 errorCode 给 AGC 修法，不绕过签名 |
| 文档数字一致性 | `apk2hap docs-metrics` | `--case cases/legado --refs <dir> --coverage <json> --check README.md,HANDOFF.md --json --report <path.json>` | canonical JSON（无时间戳，同输入同输出）；rc=1 = `--check` 发现文档数字漂移，输出 file:line + expected/actual |
| ArkTS 错误分诊 | `apk2hap explain-errors` | `--log <path> --root <dir> --max <n> --rule <glob> --json --report <path>` | 规则 / 位置 / 修法锚点清单（`--json` 不受 `--max` 截断）；有错也 rc=0，2=输入不可解析 |
| MCP 薄包装 | `apk2hap mcp-server` | `--cwd <dir> --allow <a,b> --timeout <ms>` | 长驻 JSON-RPC over stdio（newline-delimited），前台不返回、不产文件；由 MCP 客户端 spawn |
| 工具清单门面 | `apk2hap tools` | `--spec`（`--json` 同义，缺省亦然）`--help` | 清单 JSON 原文到 stdout（末尾换行）；DSH 插件靠它走进程边界取清单。清单读不到/非法 exit 1、未知参数 exit 2 |
| 进度总览 | `apk2hap progress` | `--project <dir> --analyze <path> --pack <path> --case <dir>`（可重复）`--fidelity <path>` | 进度报告（含 stale / unpaired 与全部缺失项）；rc=1 = 读取/JSON 解析失败 |
| HAP 签名 | `apk2hap sign-hap` | `--hap <path> --profile <p7b> --keystore <p12> --keystore-password <env:VAR / value> --key-alias <a> --key-password <env:VAR / value> --cert <cer> --out <signed.hap> --tool <jar> --java <path>` | 签名后的 HAP；先删旧产物、失败清理半成品，密码支持 `env:VAR` 从环境变量读 |
| 边界分诊 | `apk2hap triage-boundary` | `--root <dir> --json / --md --out <path> --min-lines <n>`（默认 100）`--top <n>`（默认 8）`--closure-size --verdict <path>` | 代码行边界漏斗报告（只读，报告内路径相对 `--root`；`--closure-size` 为候选抽最小闭包） |

| 设备 UI 核查 | `apk2hap ui-check` | `--target <ip:port> --bundle <name>`；`[--hap <pkg.hap> --install]` `[--ability <name>]` `[--routes <routes.json>]` `[--expect <expect.json>]` `[--cold --emulator-instance <n>]` `[--snapshots <dir>]` `[--json] [--report <path>] [--log <path>] [--timeout <ms>] [--hdc <path>] [--hilog-filter <regex>]` | 逐页 dump 组件树 + 截图非全黑 + 动作前后归一化 diff + hilog forbid 命中；fail-closed 逐条给 route/断言名/快照（默认 `out/ui-check/<bundle>`）；exit 0 全 PASS、1 任一 FAIL、2 用法/前置缺失、3 环境不可用 |

- `mcp-server` 虽是 `--list` 里的正式子命令（`apk2hap mcp-server` 可直接跑），形态是长驻服务而非批处理：不在流水线里调用，前台不返回。
- 上表 16 条 + 上文 18 条 = `--list` 全部 34 条；差异由 `tests/skill-frontmatter.test.ts` 第 9 条在运行时读 `--list` 断言，缺一条即红。
