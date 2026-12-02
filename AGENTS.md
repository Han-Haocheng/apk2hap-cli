# AGENTS.md

`apk2hap-cli` **独立仓**的约定：入口分工、台账、门禁、发布形态与提交纪律。
本文件随包走——包被单独检出时这些约束仍完整可读，不依赖任何仓外文件的补充说明。

## 1 仓库与远端

| 项 | 值 |
|---|---|
| origin | https://github.com/Han-Haocheng/apk2hap-cli.git |
| 分支 | `main` |
| 形态 | 独立 git 仓，自带 `.git`；**不在任何 npm workspace 内**，不再假设有上级 workspace 根 |
| 与聚合仓的关系 | 只读：`harmony-support` 在 `projects.json` 登记本仓 `tracking: separate`，不跟踪本仓文件、不代跑本仓测试、不代管本仓提交 |
| 提交与推送 | 都在本仓内进行；聚合根里 `git add apk2hap-cli/…` 无效（根 `.gitignore` 已忽略该路径） |

仍然适用的全局约束（内联，不再外链）：提交前门禁必须绿；`git push` 只在操作者明确要求时执行；不提交 `.agents/`、`out/`、`dist/`；不改测试断言；不改工具名、命令与退出码契约。

## 2 包定位与入口分工

源码级 APK→HAP 迁移流水线。Node >= 22.13（`engines`），零运行时依赖，devDependencies 仅 `@types/node`、`esbuild`、`typescript`。
源码树直接跑 `.ts`（Node 类型擦除）；**发布形态必须先构建成 `dist/*.js`**（见 §5）。包名 `apk2hap-cli`，`bin` 为 `apk2hap`，本文件路径都相对包根。

| 路径 | 职责 |
|---|---|
| `bin/apk2hap.mjs` | 唯一可执行分发器：`apk2hap <子命令>`；`--list` 列全部子命令（当前实测 34 条，以命令输出为准），未知子命令退出码 2 |
| `cli/*.ts` | 命令行门面：每个文件一个 CLI，参数、`--help`、退出码、stdout/JSON 是对外契约 |
| `src/**` | 实现：adapters、arkts、build、closure、device、golden、inventory、orchestration、reporting 等域，另含 `repo-root.ts` |
| `tests/*.test.ts` | `node --test` 套件（含 fixtures）；断言是行为契约，迁移或重构不改断言 |
| `rules/` `adapters/` `templates/` | 规则数据、语言适配器契约、工程模板：只读知识，不被代码写 |
| `cases/` | 复现案例夹具（harness、golden/actual 数据、案例脚本） |
| `scripts/` | 跨 CLI 的 Node 脚本：`stage-case.mjs`、`acceptance.mjs`、`build-dist.mjs`、`self-check.mjs`、`float-contract.mjs`、`gen-cpf-index.mjs`、`semantic-*.mjs`、`pack-install-check.mjs`、`tests-fast.mjs`、`release-check.mjs` |
| `skills/` | 给 agent 的固定操作流程（SKILL.md） |
| `dist/` | 构建产物（已 gitignore），只由 `npm run build:dist` / `prepack` 生成，不手改 |

依赖方向固定：`cli/` → `src/`，域之间按既有契约；禁止 `src` → `cli`，禁止域间循环，禁止写数据目录。
外部证据（`out/`、`cases/*/ts/`、`cases/*/src/store-only/`）不入库，二阶段转写产物只在本地保留。

## 3 台账

本仓台账在 `.agents/`（已 gitignore，只留本地，随仓走）：

| 目录 | 内容 |
|---|---|
| `.agents/flow/flow.json` | 流程契约（schema 2） |
| `.agents/tasks/` | 任务记录 `T-YYYYMMDDHHMMSS`（父卡下的子卡带 `-NN` 后缀） |
| `.agents/decisions/` | 决策卡；阻塞决策命中暂存文件时门禁失败 |
| `.agents/gates/` | 门禁定义 |
| `.agents/flow/logs/` | 门禁运行记录 |

读写入口只有两个：`flow` CLI（`node /mnt/d/Project/project-flow/packages/cli/bin/flow.mjs …`，在包根执行）与 agent 工具的 `flow_*`。
**不要手写台账 JSON。** 本仓台账随本仓走；聚合根台账只做子仓登记，不代管本仓任务，本仓也不改根台账的门禁定义。

## 4 门禁

本仓 `.agents/gates/` 共 5 条（4 条启用 + `release` 关闭）；实际值以 `flow gate list` / `flow gate show <id> --json` 输出为准。

| id | 阶段 | 作用 |
|---|---|---|
| `precommit` | commit | 4 步：`git diff --cached --check`、`check decisions`、`task archive`、`check description` |
| `tests` | commit | 1 步：`npm run tests-fast`（超时 600s）。按改动选测试；命中 `scripts`/`bin`/`cases`/`templates`/`fixtures`/`package.json` 即升级为全量；纯文档改动须带 `--allow-doc-only` 才放行 |
| `staged-files` | commit | `flow check staged --allow …`：暂存区必须落在允许的路径前缀内 |
| `session-open` | manual | 要求会话心跳活跃 |
| `release` | release | 占位：未定义发布基线标记，保持关闭 |

`self-check`（假绿自检）与 `float-contract`（表新鲜度）**不在本仓 precommit 里**：聚合根 precommit 会代跑 `node apk2hap-cli/scripts/self-check.mjs` 与 `node --test apk2hap-cli/tests/float-contract.test.ts`；本仓要单独验就 `npm run selfcheck` / `npm run float-contract`。
`tests` 门禁自 2026-11-30 起只跑 `tests-fast`（决策 `D-20261130-02`，choice=fast-only）：全量与打包契约由 PR 上的 CI 承担，本地只留快速反馈。

- 它证明的是「被改动映射到的域绿了」，**不证明全量绿**；合并前看 CI，发布排演也要再跑一次全量。
- 无改动时它跑 0 条并 rc=0（fail-open，纯台账提交没有被测物，可接受）。
- 纯文档改动默认仍 `exit 2`（不静默通过）；要放行须显式加 `--allow-doc-only`，且它只对「全部改动都是文档」生效，并把每个文件名打印出来。

为什么步骤命令不直接写 `node --test`：

- project-flow 在 `lib/gates/records.mjs:385` 硬编码：工作区改动全为 `.md` 时，「重」步骤整步跳过，本次运行仍记 `ok=true`；而 T 卡 done 前置只看最近一次 tests 的 `ok=true`，一次空跳就能满足「刚测过」。
- 绕开方式：命令里不出现 `node` 与 `--test` 连写的字面量；`npm run tests-fast` 走的是 `scripts/tests-fast.mjs`，不含该字面量。
- 维护注意：任何 `flow gate update` 或重写 steps 都会把它打回并可能重置 `timeoutSeconds`；改完必须 `flow gate show tests --json` 核对。

三条实测事实（2026-11-30 验，写下来是为了不再靠记）：

1. **旧写的 900s 从未生效**：heavy 步骤有 `min(900, 180)` 的硬上限，运行时被截成 180s。
2. **同步阻塞免疫 `--test-timeout`**：`--test-timeout=500` 配同步 `sleep 3`，wall 3125ms 仍 PASS。所以超时值不是「进程挂起」的保险，`spawnSync` 必须自己带 timeout。
3. **PR 绿 ≠ main 绿**：`tests/cases-runner-outroot.test.ts` 曾因作者机器路径缺失在 CI 里 skip、在作者机上红（#49/#50）。凡是靠环境门控 skip 的用例，都要问一句「它在别人机器上是执行还是跳过」。

**门禁口径提醒**：`staged-files` 的允许前缀已是仓内口径（`src`/`cli`/`tests`/`rules`/`scripts`/`skills`/`cases`/`templates`/`adapters`/`bin`/`docs`/`.github` 加根文件清单），2026-11-30 实测与 `git ls-files` 的顶层条目全覆盖。其中 `--allow HANDOFF.md` 是死条目（该文件既不在库也不在工作树），无害，暂不清理。提交前仍应 `gate show staged-files --json` 核对；被挡时按台账改门禁定义，不要 `--no-verify` 绕过。

跑门禁（在包根）：

```bash
node /mnt/d/Project/project-flow/packages/cli/bin/flow.mjs gate run precommit
node /mnt/d/Project/project-flow/packages/cli/bin/flow.mjs gate run tests
node /mnt/d/Project/project-flow/packages/cli/bin/flow.mjs doctor --json
```

`gate install-hook` 可把 commit 阶段门禁绑到 git pre-commit，本包默认不装，由操作者显式开启。

## 5 发布与安装形态

源码树「无构建步骤」只对开发态成立；装到用户机器必须先构建：

| 步骤 | 命令 |
|---|---|
| 构建 | `npm run build:dist`（`scripts/build-dist.mjs`；`npm pack` 时 `prepack` 自动跑，不用手敲两次） |
| 打包 | `npm pack` → `apk2hap-cli-<version>.tgz`（当前 `0.2.1`） |
| 升级安装 | `npm i -g --prefix <prefix> <tgz 或包目录>` |
| 装后自检 | `node scripts/pack-install-check.mjs`（pack → 装临时前缀 → 断言 `--list` 条目一致、`--help` rc=0、真实 case 两阶段、`--version` 次行为 `build <sha>`、安装目录不被写脏） |
| 发版 | 打 `v*` tag，由 `release.yml` 自动出 GitHub Release（详见 `docs/release.md`） |

- `package.json` 的 `bin` 指向 `./dist/bin/apk2hap.mjs`：源码树跑 `node bin/apk2hap.mjs`，安装后跑 `apk2hap`。
- 发布内容由 `files` 白名单决定：`dist/ bin/ cases/ rules/ templates/ adapters/ skills/ tools-spec.json README.md`。`dist/` 不入库但必须入包。
- `LICENSE` = MIT（`Copyright (c) 2026 Han-Haocheng`），与 `package.json` 的 `license` 一致。
- README 双语维护：英文 `README.md`（主件，在 `files` 里）+ 中文 `README.zh-CN.md`（对照件，不在 `files` 里）。README 命令表与 `--list` 不一致时**以 `--list` 为准**，并在同一次提交里同步 README。

## 6 提交流程

1. 先建任务：`flow task add --title <目标> --type feat|fix|docs|refactor|test|chore`，标题即目标。
2. 按文件路径切片：一个提交只动同一片（`src/`、`cli/`、`tests/`、`rules/`、`cases/`、`docs/`），用 pathspec 提交。
3. 提交前跑 `precommit` 与 `tests` 到绿；红了先修，不写「已知失败」。
4. 任务进入 `queued-review` 前补齐 acceptance（`cmd:` / `gate:` 条目），`flow task verify <id>` 过一遍。
5. `git push` 只在操作者明确要求时执行；推不动就留本地等。提交与推送都在本仓内完成，不经聚仓代提。

## 7 禁止事项

- 不把 `.agents/`、`out/`、`.dsh-ops/`、`dist/`、`cases/*/ts/` 提交进库。
- 不在同一提交里混入与任务无关的格式化或重命名。
- 不以「稍后补」为理由绕过失败门禁；绕过要走 `flow decision` 台账并写明影响面。
- 不手改门禁日志与心跳记录来制造绿色；不手改 `dist/` 产物代替构建。
- 不改工具名、命令与退出码契约；不为「结构好看」改数据目录布局。

## 8 代理派工纪律

代理是本仓的并行执行单位。一个域长期绑定一个正统代理名，同域续派，不按任务新建——这条纪律让代理名册可对账，也避免把同一份域知识分散到多个一次性会话里。

### 8.1 规则

1. 派工前先列代理名册，同域已有 inactive 代理就用 `send_message` 续派，不新建。
2. 只有该域确实没有代理时才新建；新建沿用既有命名，不加 `-v2`/`-v3`/`-final`/`-recheck`/`-full` 这类按轮次的后缀。
3. 一个域只保留一个正统名；既有轮次变体算历史遗留，可以续派，但不得当作新命名的参考。
4. 每次派工把代理名写进任务卡 `notes`，便于收口对账。
5. 两个代理不得同写一个文件；派工按文件域（`src/`、`cli/`、`tests/`、`skills/`、`docs/`）切片。
6. 续派前核一次状态；inactive 只说明当前没在跑，不代表上一个任务已交付。

### 8.2 域名册

| 域 | 正统代理名 | 职责 | 何时新建 |
|---|---|---|---|
| 门禁与测试执行 | `gate-runner` | 跑 `precommit`/`tests`/`self-check`/`float-contract`，交回原始输出与逐步骤结论 | 该域无 inactive 代理时 |
| 代码评审 | `case-reviewer` | 按域审 diff，给 accept/reject/request-rebase 与理由 | 该域无 inactive 代理时 |
| 台账与卡状态 | `ledger-fixer` | `flow task/gate/decision` 读写、卡状态推进与对账 | 该域无 inactive 代理时 |
| 分诊与只读分析 | `issues-triager` | issue 复现取证的只读分析、归因与派工建议 | 该域无 inactive 代理时 |
| 编排与 CLI 实现 | `case-dryrun-issue1` | `src/orchestration/`、`cli/` 的实现与配套测试 | 该域无 inactive 代理时 |
| arkts 探测实现 | `probe-trio-issue467` | arkts/lint/probe 侧实现与 fixtures | 该域无 inactive 代理时 |
| 文档与技能 | `skill-docs-issue13-14` | `skills/`、`AGENTS.md`、README 等纯文档改动 | 该域无 inactive 代理时 |
| 其余杂项实现 | 续派既有实现代理 | 不新开域，落到最接近的实现代理（上两行之一） | 既有实现代理全部不可续派时 |

### 8.3 历史遗留

`gate-runner` 家族有 16 个按轮次命名的变体（`-selfcheck`、`-full`、`-scan`、`-corpus`、`-contract`、`-paths`、`-final`、`-recheck`、`-outroot`、`-resolution`、`-v3`、`-docs`、`-skill-final`、`-helpform`、`-uicheck`、`-readme`），来历是早期按任务新建代理、跑完即弃。
这些变体仍可续派（名册里查到就给它们派），但不再新建；文档、新卡与任务 notes 一律写 `gate-runner`。

### 8.4 自检

- 派工前：用 `list_agents` 列出名册，逐条比对 §8.2 的域归属，确认续派对象与写域互斥。
- 收口时：确认本轮未新增代理名；若新增，必须在本节 §8.2 表格登记域、正统名、职责与何时新建。
