# apk2hap-cli

**Status: v0.2.2 · pre-1.0 · Node >= 22.13 · MIT**

源码级 APK→HAP 迁移流水线（面向鸿蒙 ArkTS）：先判路线，再抽最小可编译闭包，用 golden 对拍
证明逻辑模块等价，UI 走 ArkUI 模板替换，构建 / 签名 / 设备环节 fail-closed。APK 只用于栈指纹
判定——反编译走外部 REA MCP，本工具不产出源码。

## 1. 能力范围（L1–L6 + X）

| 层 | 产出 | 准出判据 |
|---|---|---|
| **L1** 分诊与范围 | 路线裁决、最小闭包、上下文包 | verdict 不为 `low`；闭包目录 + `context.md`；记下 `closureMode` / `closureSha256` |
| **L2** 语义转写 | golden 数据、可运行 TS、`actual.json` | golden 两次跑一致，`residuals=0` |
| **L3** 平台 API 适配 | `mapped` / `manual` / `unmapped` 命中清单 | `.ets` 里无遗留 Android 符号 |
| **L4** UI 适配 | ArkUI 骨架 + `manualPoints` | 每个 `manualPoint` 都在映射文档里登记处置 |
| **L5** 工程与构建 | HAP、签名 HAP、设备证据 | `BUILD SUCCESSFUL`；签名 HAP 可安装；不绕过签名 |
| **L6** 行为验证 | 保真 / diff / lint / 可达性报告 | 保真 100% 且无 MISSING、lint 0 ERROR、`arktsErrors=0` 且 `signingErrors=0` |
| **X** 编排 | 阶段报告与逐阶段日志 | 无 FAIL、无 SKIP（WARN 允许） |

L6b 全绿不能反推 L6a：行为等价只由保真 100% 证明。

## 2. 安装与升级

发布形态必须先构建——`bin` 指向 `./dist/bin/apk2hap.mjs`，`dist/` 由
`scripts/build-dist.mjs` 生成，`prepack` 会自动跑它。

```bash
npm pack                        # -> apk2hap-cli-0.2.2.tgz（prepack 顺带构建 dist/）
npm i -g --prefix "$HOME/.local" apk2hap-cli-0.2.2.tgz
apk2hap --version               # 首行：apk2hap-cli 0.2.2 (<前缀根>)
                                # 次行：build <12 位 sha>
```

`--prefix` 是任选的可写前缀，装完二进制就在该前缀的 `bin/` 下（本例 `~/.local/bin/apk2hap`）；
本次发布只在临时前缀下验证过。`--version` 次行来自 `dist/build-info.json`（12 位 git sha，
工作树有改动时附「（工作树有改动）」）；没有该文件时打 `build source（未构建）`。
升级就是重新打包重装，没有自更新。源码树里用 `node bin/apk2hap.mjs <cmd> …`；
`node cli/<cmd>.ts …` 等价，参数完全一致。`package.json` 无 `dependencies`
（devDependencies 仅 `@types/node`、`esbuild`、`typescript`）。

装包时还会把随包的技能放进 agent 技能目录：默认 `~/.agents/skills/apk2hap/`；若
`~/cc-switch/skills` 存在则装到 `~/cc-switch/skills/apk2hap/`；`APK2HAP_SKILLS_DIR`
覆盖两者（开头的 `~` 会展开）。每次安装先删整个 `apk2hap/` 再整拷（升级不残留旧文件），
并写 `.install.json`（版本、安装时间、来源目录）。跳过方式：`npm install --ignore-scripts` 或
`APK2HAP_SKIP_SKILL_INSTALL=1`；手动重装 `node bin/install-skills.mjs`（支持
`--dry-run` / `--json`）。技能装失败不会让 `npm install` 失败。
注意 npm 自身可能默认拦住安装脚本（npm 12 即如此）；被拦只是延后：首次运行任意 `apk2hap`
命令时，分发器发现标记缺失或版本不同会静默补装一次，所以不需要手动处理
（手动路径 `node bin/install-skills.mjs` 仍保留）。

## 3. 快速开始

```bash
node bin/apk2hap.mjs --help                 # 用法与全部子命令清单
node bin/apk2hap.mjs --list                 # JSON：每个子命令的 name / description / file
node bin/apk2hap.mjs case --list --json     # 只读：发现到的 case、stage 与就绪状态
```

三条都 exit 0。`--list` 当前报 **34** 条子命令，以该输出为准
（`scripts/pack-install-check.mjs` 会断言装出来的条目数与之相等）。要判一棵树：
`node bin/apk2hap.mjs detect-stack --root <dir> --json` 写 `out/stack/verdict.json`，
退出码 0/1/2/5/6（见 §5）。

## 4. 子命令总览

| 域 | 命令 | 作用 | 典型产物 |
|---|---|---|---|
| 判定 / 分诊 | `detect-stack` | L1 路线裁决：源码树，或 APK 的 central directory 条目名 | `out/stack/verdict.json`（`stack-verdict/3`） |
| | `analyze-coupling` | 按语言统计可自动转写覆盖率；`--scoped` 才是 `port` 的门线口径 | 报告（`--json`）；仅 scoped 结果可作门线 |
| | `triage-boundary` | 按平台耦合/依赖面拆分低 API Kotlin 文件并排候选 | 漏斗计数 + top-N 报告（`--json` / `--md`） |
| | `assess-conversion` | 四类转换占比评估，只评估不转换 | `out/conversion-share/{tool,conservative}-report.{json,md}` |
| 闭包与上下文 | `extract-closure` | 从 entry 抽 JVM 最小可编译依赖闭包 | 闭包目录 + `--report` JSON（`closureMode`、`closureSha256`） |
| | `pack-context` | 生成转写阶段用的确定性 Markdown 上下文包 | `out/context.md` + `out/context.json` |
| golden 与保真 | `gen-golden` | golden 生成 + 稳定性门禁：两次输出必须逐字节一致 | `golden.json`（一致才写） |
| | `verify-fidelity` | golden 与 actual 逐项比对，必须 100% 且无 MISSING | 比对报告（`--json`） |
| | `diff-gate` | 适配 diff 门禁：只允许 type-only 与 import-path 变更 | 报告 JSON（`--report`） |
| 转写与适配 | `transcribe-pack` | 语义转写任务包（`agentSlots` + prompt） | `out/transcription/transcription-task.json` + `prompt.md` |
| | `adapt-arkts` | ArkTS 机械适配 codemod，只动类型层 | adapted `.ets` 目录 + `--report` |
| | `arkts-fix` | 对 `adapt-arkts` 产物做高置信机械修复（原型，未接 `port`） | 修复后输出副本目录 |
| | `ui-skeleton` | Compose 单页 → ArkUI 骨架（MVP，白名单启发式，不是 codemod） | `--out` 下的 `<Name>.ets` + `mapping.md` |
| | `resource-map` | Android 资源 / Manifest / 权限 / Ability 映射，保守不伪造 | 映射片段 + `--report` |
| | `dependency-advisor` | Android 依赖与 API 替换工作单 | `out/dependency-advisor/dependency-worklist.{json,md}` |
| | `arkts-query` | 离线查 ArkTS / HarmonyOS API 声明与 Android 等价映射 | 索引在 `out/arkts-index` |
| 构建 / 签名 / 设备 | `build-hap` | 构建 HAP（不签名），`BUILD SUCCESSFUL` 即通过 | 日志 `out/logs/build-hap.log` |
| | `sign-hap` | 用 SDK 26 `hap-sign-tool.jar` 本地签名，可选安装/启动/截图 | 必填 `--out` 指定的签名 HAP |
| | `device-test` | 真机检查/安装/启动/hilog/截图；安装失败按 errorCode 给 AGC 修法，不绕过签名 | 报告 JSON + `out/logs/device-test.log` |
| | `ui-check` | 设备 UI 核查：dumpLayout 组件树、截图非全黑、前后 diff、hilog | `out/ui-check/<bundle>/` 快照 + 报告 |
| | `check` | 一条命令做正常 build + 整个 `src` 可达性探针 | 未编译清单 JSON（`--report` 不得落在 `--project` 内） |
| | `reachability-probe` | 全量可达性门禁：临时副本注入探针后构建 | 报告 JSON（`--keep` 保留副本） |
| | `lint-arkts` | 工程内构建并按规则分类 ArkTS 错误 | `out/logs/lint-arkts.log` |
| | `doctor` | 环境/工程预检，逐项 PASS / FAIL / WARN / SKIP（item 集固定，缺工具时变 SKIP 并给原因，而不是整条消失） | `--json` / `--report`；无 FAIL 才继续 |
| 报告与工具 | `port` | 门禁编排器：按序跑流水线阶段 | `out/port-report.json` + `out/logs/<stage>.log` |
| | `case` | 通用 case runner，跑 `cases/` 或外部语料 | `out/case-report.json` |
| | `progress` | 只 join 已有产物，绝不重新扫描源码 | 进度报告；产物全缺时 exit 0 |
| | `explain-errors` | 把 ArkTS 错误变成规则 / 位置 / 修法锚点 | 清单 JSON（`--max` 只截断人读输出） |
| | `docs-metrics` | canonical metrics + 文档数字一致性检查 | canonical JSON（`--case cases/ai-chat-repository --check README.md,README.zh-CN.md --json`） |
| | `ai-touch` | 统计 deterministic / agent / blocked 行数与 AI 次数估算 | `<out>/ai-touch.json` + `ai-touch.md` |
| | `big-const` | 扫描 `.ts` / `.ets` 里的大数组/大对象/大字符串，只扫不改写 | 报告（`--json` / `--md` / `--out`） |
| | `corpus` | 确定性抽样、过滤、双实现分歧 | `--out` 指定输出 |
| | `tools` | 把同包 `tools-spec.json` 原文打到 stdout（`--spec`）；DSH 插件与 MCP 服务器都从它取 | stdout |
| | `mcp-server` | MCP 薄包装，JSON-RPC over stdio（newline-delimited） | stdio MCP 服务 |

## 5. 退出码与 fail-closed 语义

`case` 与 `port` 用四档（`src/exit-codes.ts`，`EXIT_NOT_READY = 3`）：

| rc | 含义 |
|---|---|
| 0 | 全 PASS / WARN；只有 `optional` stage 允许 SKIP |
| 1 | 至少一个 FAIL |
| 2 | 用法或环境错误——未知 case/stage、参数不合法、`APK2HAP_CODE_ROOT` 之类配错；stderr 给完整原因 |
| 3 | 无 FAIL，但非 optional stage 因外部前置缺失（refs / SDK / hvigor、占位符未解析）SKIP |

栈判定另有自己的一套：0 可执行、1 写产物失败、2 判不出或输入被拒、5 有 external 路线、
6 无可迁移。`3` 同时是各工具自己的局部语义（`adapt-arkts` 残留、`gen-golden` 两次不一致、
`diff-gate` needs-review），不跨工具套用。

**rc 绝不能当唯一判据。** 设备 `force-stop` 之后，设备侧 `uitest dumpLayout` 仍会 rc=0，但只有
一棵空树（~420 B），所以 `ui-check` 只看内容（≥ 20 节点、截图非全黑），否则 exit 3 /
`ENV_UNUSABLE`。栈判定取 0 也不等于「无阻塞」：必须读 `blockers` 与
`out/logs/stack/verdict.json` 逐条登记。`progress` 在产物全缺时 exit 0 并打
「无可 join 的产物（尚未开始）」——那是合法的空结果，不是成功信号。

## 6. 门禁与质量

| 命令 | 作用 |
|---|---|
| `npm test` | `node --test tests/`——行为套件；断言是契约，不许为变绿改断言 |
| precommit | project-flow 提交门禁（4 步：`git diff --cached --check`、决策、任务归档、描述漂移）；在包根跑 `flow gate run precommit`，定义在本地台账 `.agents/` |
| `npm run selfcheck` | `scripts/self-check.mjs`——假绿自检：5 类已知 fail-open 必须判红 |
| `npm run float-contract` | `scripts/float-contract.mjs`——f64→f32 契约 lint（Kotlin `Float` 表对回产品侧 `.ts` / `.ets`） |
| `npm run tests-fast` | `scripts/tests-fast.mjs --run`——按改动作用域选测试，仅内循环，不构成「已验」 |
| `node scripts/pack-install-check.mjs` | 安装形态自检：打包 → 装临时前缀 → 断言 `--list` 条目一致、`--help` rc=0、一条真实两阶段 case、`--version` 次行为 `build <sha>`、安装目录不出现 `out/` |

### CI 与验证范围

CI 只跑 GitHub 托管 runner：`test`（Node 24.x / 26.x，`node --test 'tests/*.test.ts'`）与
`package`（pack → 临时前缀安装 → `--version` 次行非空 → `pack-install-check.mjs --no-case`）。
设备与 UI 链路（`device-test`、`ui-check`）以及依赖上游语料、本地 `out/` 产物的用例都不在其中：
环境门控未满足时它们 skip，套件仍然 rc=0，所以「CI 全绿」只等于托管 runner 覆盖的那部分绿。
PR 必须显式写清未覆盖项（模板见 `docs/ci.md` §2.3）；self-hosted runner 的标签、预装、secret、
fork PR 安全判据，以及「环境不可用 → exit 3」在 CI 里怎么算，见 [`docs/ci.md`](https://github.com/Han-Haocheng/apk2hap-cli/blob/main/docs/ci.md)
（仓内文档，不进 npm 包）。

## 7. 目录结构

| 路径 | 职责 |
|---|---|
| `bin/` | 唯一分发器（`apk2hap <cmd>`、`--list`、`--help`、`--version`）；未知子命令 exit 2 |
| `cli/` | 每个文件一个 CLI；参数、`--help`、退出码与 stdout JSON 是对外契约 |
| `src/` | 实现：adapters、arkts、build、closure、device、golden、inventory、orchestration、reporting |
| `rules/` | 规则数据（API 映射、UI 模式、迁移路线），只读知识 |
| `templates/` | 工程与语言 harness 模板，只读知识 |
| `cases/` | 复现案例夹具：harness、golden / actual 数据、案例脚本 |
| `skills/` | 给 agent 的固定操作流程（`skills/apk2hap/SKILL.md`） |
| `scripts/` | 跨 CLI 脚本：dist 构建、自检、案例暂存、作用域选测试 |
| `tests/` | `node --test` 套件（含 fixtures） |

产物落 `out/`（gitignored）；`dist/` 是构建产物，不手改。

## 8. 文档与技能

- `skills/apk2hap/SKILL.md`（中文）与 `SKILL.en.md`——操作技能。
- `skills/apk2hap/references/`：`commands.md`（参数与配方）、`decision-rules.md`（门线、退出码、
  映射规则）、`layers.md`（L1–L6 + X）、`operations.md`、`slice-pipeline.md`。
- `docs/migration-routes.md`——迁移路线注册表契约。

## 9. 贡献与许可

欢迎 PR。提 PR 前先把 `flow gate run precommit` 与 `npm test` 跑到绿；不要写「已知失败」，
也不要为掩盖回归去改断言或命令 / 退出码契约。MIT，`Copyright (c) 2026 Han-Haocheng`，见 `LICENSE`。

## 10. 免责声明

迁移产出需人工复核：保真 100% 只覆盖 golden 数据实际演练到的范围。本工具自动化的只是可被
命令验证的步骤，不代替 DevEco Studio。已在 Linux 验证；macOS / Windows **未验证**
（`sign-hap`、`build-hap`、`device-test`、`ui-check` 依赖 hvigor、SDK jar 与 `hdc`）。
`ui-check --cold` 只验到失败路径：成功路径未实测（issue #10）——`--cold` 只启动既有实例，
实例目录须在模拟器默认实例根（本机 `/opt/deveco-sdk/<name>`），而在 agent 沙箱里建不出这个
目录。约束与手工验收序列见 `skills/apk2hap/references/operations.md`。
