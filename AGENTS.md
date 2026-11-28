# AGENTS.md

`apk2hap-cli` 包内约定。上游全局约定见 [../AGENTS.md](../AGENTS.md)；本文件只写本包的入口分工、台账、门禁与提交纪律。
本文件与包一起走：包被单独检出时，这些约定仍然完整可读。

## 1 包定位与入口分工

源码级 APK→HAP 迁移流水线，Node >= 22，零运行时依赖，无构建步骤（直接跑 `.ts` 入口）。
包名 `apk2hap-cli`，`bin` 为 `apk2hap`；本文件内的路径都相对包根。

| 路径 | 职责 |
|---|---|
| `bin/apk2hap.mjs` | 唯一可执行分发器：`apk2hap <子命令>`，`--list` 列全部子命令，未知子命令退出码 2 |
| `cli/*.ts` | 命令行门面：每个文件一个 CLI，参数、`--help`、退出码、stdout/JSON 是对外契约 |
| `src/**` | 实现：adapters、arkts、build、closure、device、golden、inventory、orchestration、reporting 等域，另含 `repo-root.ts` |
| `tests/*.test.ts` | `node --test` 套件（含 fixtures）；断言是行为契约，迁移或重构不改断言 |
| `rules/`、`adapters/`、`templates/` | 规则数据、语言适配器契约、工程模板（只读知识，不被代码写） |
| `cases/` | 复现案例夹具（harness、golden/actual 数据、案例脚本） |
| `scripts/` | 跨 CLI 的 Node 脚本（如 `stage-case.mjs`、`acceptance.mjs`） |
| `skills/` | 给 agent 的固定操作流程（SKILL.md） |

依赖方向固定：`cli/` → `src/`，域之间按既有契约；禁止 `src` → `cli`，禁止域间循环，禁止写数据目录。
外部证据（`out/`、`cases/*/ts/`、`cases/*/src/store-only/`）不入库，二阶段转写产物只在本地保留。

## 2 台账

本包台账在 `.agents/`（已 gitignore，只留本地，随包走）：

| 目录 | 内容 |
|---|---|
| `.agents/flow/flow.json` | 流程契约（schema 2） |
| `.agents/tasks/` | 任务记录 `T-YYYYMMDDHHMMSS`（父卡下的子卡带 `-NN` 后缀） |
| `.agents/decisions/` | 决策卡；阻塞决策命中暂存文件时门禁失败 |
| `.agents/gates/` | 门禁定义 |
| `.agents/flow/logs/` | 门禁运行记录 |

读写入口只有两个：`flow` CLI（`node /mnt/d/Project/project-flow/packages/cli/bin/flow.mjs …`，在包根执行）与 agent 工具的 `flow_*`。
**不要手写台账 JSON。** 根台账不代管本包任务，本包也不改根台账的门禁定义。

## 3 门禁

本包台账自带五道门禁，定义在 `.agents/gates/`，实际值以 `flow gate list` / `flow gate show <id> --json` 的输出为准：

| id | 阶段 | 作用 |
|---|---|---|
| `precommit` | commit | 空白字符、决策阻塞、任务归档、描述漂移、`self-check`（假绿自检）、`float-contract` 表新鲜度 |
| `tests` | commit | 本包测试（命令见下方说明，耗时以实测为准，不在文档里追写死数字） |
| `staged-files` | commit | 暂存区必须落在允许的路径前缀内 |
| `session-open` | manual | 要求会话心跳活跃 |
| `release` | release | 占位：未定义发布基线标记，保持关闭 |
| `tests-fast` | manual | 作用域测试选择器：**仅内循环**，不构成「已验」。命中 `tests/fixtures/`、`cases/`、`templates/`、`scripts/`、`bin/`、`package.json` 时自动升级全量；选不出测试时 exit 2 而非静默通过 |

为什么 tests 门禁不直接写 `node --test`：

- project-flow 在 `lib/gates/records.mjs:385` 硬编码：工作区改动全为 `.md` 时，「重」步骤整步跳过，本次运行仍记 `ok=true`；而 T 卡 done 前置只看最近一次 tests 的 `ok=true`，一次空跳就能满足「刚测过」。
- 绕开方式：步骤命令不出现 `node` 与 `--test` 连写的字面量，改走 `npm test`（`package.json` 的 `scripts.test` 即 `node --test tests/`，语义不变）。
- 维护注意一：任何 `flow gate update` 或重写 steps 的路径都会把它打回，并可能把 `timeoutSeconds` 重置为 600；改完必须用 `flow gate show tests --json` 核对命令与超时值。
- 维护注意二：这是绕上游硬编码的变通，不是设计；上游修好后应改回直白写法（`node --test tests/`）。

跑门禁（在包根）：

```bash
node /mnt/d/Project/project-flow/packages/cli/bin/flow.mjs gate run precommit
node /mnt/d/Project/project-flow/packages/cli/bin/flow.mjs gate run tests
node /mnt/d/Project/project-flow/packages/cli/bin/flow.mjs doctor --json
```

`gate install-hook` 可把 commit 阶段门禁绑到 git pre-commit，本包默认不装，由操作者显式开启。

## 4 提交流程

1. 先建任务：`flow task add --title <目标> --type feat|fix|docs|refactor|test|chore`，标题即目标。
2. 按文件路径切片：一个提交只动同一片（`src/`、`cli/`、`tests/`、`rules/`、`cases/`、`docs/`），用 pathspec 提交。
3. 提交前跑 `precommit` 与 `tests` 到绿；红了先修，不写「已知失败」。
4. 任务进入 `queued-review` 前补齐 acceptance（`cmd:` / `gate:` 条目），`flow task verify <id>` 过一遍。
5. `git push` 只在操作者明确要求时执行；推不动就留本地。

## 5 禁止事项

- 不把 `.agents/`、`out/`、`.dsh-ops/`、`cases/*/ts/` 提交进库。
- 不在同一提交里混入与任务无关的格式化或重命名。
- 不以「稍后补」为理由绕过失败门禁；绕过要走 `flow decision` 台账并写明影响面。
- 不手改门禁日志与心跳记录来制造绿色。
- 不改工具名、命令与退出码契约；不为「结构好看」改数据目录布局。
