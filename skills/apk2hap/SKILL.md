---
name: apk2hap
description: apk2hap 用于源码树到鸿蒙 ArkTS 的 HAP 迁移编排：输入是源码树或栈判定结果，APK 只做指纹判定与交接（反编译走外部 REA MCP，不产出源码）；先判栈并按 0/1/2/5/6 处理退出码，逻辑模块用 golden 对拍证明等价，UI 走整体模板替换（9 个实测模式）且先组件后模板，门禁 fail-closed。
---

# apk2hap

> **两种运行形态**：发布态 `apk2hap <cmd> …`（npm 安装；`--version` 第二行是构建 sha；能否对到上游看 `--version --json` 的 `build.pushed`——本地/未推送提交可能查无此提交）；源码树开发态等价 `node cli/<cmd>.ts …`（参数不变）。本页命令默认给发布态写法。

[仓库 README](https://github.com/Han-Haocheng/apk2hap-cli/blob/main/README.md) · [English](SKILL.en.md)

源码树到 HAP 的执行技能：先判栈，再按五步推进；APK 只做指纹判定与交接（反编译走外部 REA MCP，不产出源码）。机械动作交给 CLI，agent 只做判断与例外。

## 何时用 / 不用
- 用：纯逻辑模块，能产 golden 对拍；上游会反复同步、需要可复验。
- 用：UI 需要整体替换为 ArkUI，且目标页能归入 9 个实测模式之一。
- 用：要 fail-closed 门禁与可交接的栈判定（0/5/6 都有明确产物）。
- 不用：APK 反编译取源码——本技能只做指纹判定与交接，反编译走外部 REA MCP。
- 不用：反射/插件化、手势/动画等跑不出 golden 的模块。
- 不用：只改签名/配置/打包、不迁移代码。

## 核心循环（5 步）
1. **判栈**：`apk2hap port --src <project> --stages analyze`，读 `out/logs/stack-gate.json`。0 才继续；1/2/5/6 按退出码处置；0 也要读 `blockers` 与 `verdict.json`；`--skip-stack-gate` 仅调试。
2. **定范围**：`apk2hap analyze-coupling --root <src> --lang <id> --scoped`（与 port analyze 同源）；门线单位、分母范围与冲突处置见 [references/decision-rules.md](references/decision-rules.md)；未带 scope 的分母不作门线依据。
3. **抽闭包与 golden**：`apk2hap extract-closure --root <project> --entry <file> --lang <id> --out out/<case>/closure --report out/<case>/closure.json --closure-mode minimal` → `apk2hap pack-context --closure out/<case>/closure --out out/<case>/context.md`（在 gen-golden 之前）→ `apk2hap gen-golden`；报告记 `closureMode` 与 `closureSha256`；`package-complete` / `full` 只作可选/慎用；无 golden 不采信，已有 golden 先重跑到临时 `--out` 比 sha256。
4. **转写**：`apk2hap transcribe-pack --closure <dir> --out out/transcription --golden <golden.json>` → 按 `agentSlots` 写 TS → `apk2hap adapt-arkts --src <ts> --out <ets> --ets --fail-on-residual`，残差归零；`blocked` 槽不写，`manual` 槽登记处置；映射命中不等于完成。
5. **验证与构建**：L6a 行为对拍 `apk2hap verify-fidelity --golden <g> --actual <a>`（100%，无 MISSING）先做；L6b 可编译可装 `apk2hap diff-gate` / `apk2hap lint-arkts` / `apk2hap reachability-probe`；L5c 出包 `apk2hap build-hap`。L6b 全绿不代表转对了，两者不可互替。

## 退出码与信号
- 0 可继续（仍读 `blockers` / `verdict.json`）；1 执行/产物失败；2 判不了补 `--src`/`--stack-input`；5 external 走 handoff（读全部 limits）；6 终止。
- 优先级 **2>1>5>0>6**；5 先于 6；6 前提无 external；SKIP 不算过。完整语义与例外见 [references/decision-rules.md](references/decision-rules.md)。
- `case` / 编排器另有 0/1/2/3 四档：0 全 PASS/WARN（仅 optional SKIP）；1 有 FAIL；2 用法或环境错误（含未知 case / 未知 stage、`APK2HAP_CODE_ROOT` 配错，stderr 带原因与「已尝试」清单）；3 无 FAIL 但非 optional stage 因外部前置 SKIP（`EXIT_NOT_READY`），既不是通过也不是工具故障。

## 硬规则
1. 无 golden 不采信；golden 失效（sha 变）先重产再转写。
2. fail-closed：SKIP 与 FAIL 同罪；不写「已知失败」、不手改日志。
3. 自动转写准入按**切片级 ROI**（`autoLines ≥ setupCost` 且 `closureFiles ≤ 20`；工程级 `verdict=low` 不等于停），口径见 [references/decision-rules.md](references/decision-rules.md)。
4. 映射命中 ≠ 自动完成：`kind`/`automation` 只分 mapped/manual；`manual-only` / `architecture` 留人工槽；`blocked` 只来自闭包 blocked 文件/槽。
5. 层间只通过磁盘产物交接（闭包、任务包、golden、报告、HAP）；缺产物就是没完成；一个模块、一个层次、一个写域。
6. 回退必须带产物路径 + 门禁原始输出；不自行挑更好看的数字，不改 golden 迁就差异。

## UI：整体模板替换，先组件后模板
- 实测 231 页聚成 **9 个实测模式**（7 机械可套、2 专用不可生成），覆盖 96.1%；未覆盖 9 页逐页定制。
- 页面代码行 56.9% 是自定义组件调用；模板最多覆盖 43.1%，真正由模板生成约 25.6%，其余 17.2% 逻辑行仍需人写。
- 顺序：① 按 [rules/ui-component-contracts.md](https://github.com/Han-Haocheng/apk2hap-cli/blob/main/rules/ui-component-contracts.md) 重写 Top50 组件 → ② 按 [rules/ui-arkui-patterns.md](https://github.com/Han-Haocheng/apk2hap-cli/blob/main/rules/ui-arkui-patterns.md) 的 9 模式套页面模板 → ③ 补齐 17.2% 逻辑行；模板只给页面骨架与组件调用点，**不生成组件内部实现**。
- 先套模板会把组件调用内联进骨架、返工放大；生成物必须过 L5c build/lint/reach 门禁；`apk2hap ui-skeleton` 只对单个 Compose `.kt` 生成结构骨架与 `manualPoints`，并在 `mapping.md` 的 `## 人工点` 逐条登记处置。

## 细节点这里
- 分层契约与命令全集：只经 [references/layers.md](references/layers.md)（L1–L6 与 X）与 [references/commands.md](references/commands.md)（全部子命令与产物；参数以各 CLI `--help` 为准），正文不展开 L1–L6。
- 判定细则（门线三条既定口径、退出码、0≠无阻塞、映射、golden）：[references/decision-rules.md](references/decision-rules.md)。
- 失败处置、人介入点、案例落盘清单：[references/operations.md](references/operations.md)。
- 子代理切片流水线（内联派工单 + 十步表）：[references/slice-pipeline.md](references/slice-pipeline.md)。
- 运行形态速查：安装 / 升级 `npm pack --pack-destination /tmp` → `npm i -g --prefix "$HOME/.local" /tmp/apk2hap-cli-*.tgz`；`apk2hap --version` 首行 `apk2hap-cli <ver> (<包根>)`、次行 `build <12 位 sha>`（源码树无 `dist/build-info.json` 时为 `build source（未构建）`，工作树有改动带「（工作树有改动）」）；安装形态自检 `node scripts/pack-install-check.mjs` 必须 rc=0。命令表见 [references/commands.md](references/commands.md)。
- 运行基准：只读数据随代码包（`cases/`、`rules/`、`templates/`、`adapters/`、`skills/`），运行产物与日志落**调用者 cwd**：stages 子进程 cwd = 调用者 cwd；**runner 子进程 cwd 仍是包根**（脚本内相对路径按包根解析），其产物由 CLI 追加 `--out-root <调用者 cwd>` 搬回调用者 cwd；安装目录不得被写。
- case 语料与缓存键：`--case` 顺序 = 绝对路径 → `--cases-dir`/`$APK2HAP_CASES_DIR` → `<cwd>/cases/<v>` → `<cwd>/<v>` → 工具自带 `codeRoot/cases`。**该顺序只适用于 `--case`**：`--list` 的发现面只有一档——`--cases-dir`/`$APK2HAP_CASES_DIR` 指定的目录，缺省 = 工具自带 `cases/`，不扫 `<cwd>/cases` 与 `<cwd>/`（目录不存在 exit 2），按外部语料判断 case 存在与否必须显式带 `--cases-dir`（以 `--help`/`--json` 输出为准）；报告 `casesSource` 必须 ≠ `codeRoot`；`apk2hap case --case <id> --digest --json` 出 `caseSha`/`toolSha`/`digest`（只算摘要、不跑 stage、不写 `out/`）。详见 [references/operations.md](references/operations.md)。
- 失败定位与探针：stage FAIL 的 `summary` 已带 stderr 末 3 行 + 日志绝对路径（`out/logs/case-<id>-<stage>.log`）；`reachability-probe --strip-signing`（默认关）剥副本 `signingConfigs`，签名/profile 类失败单列 `signingErrors` 不计入 `arktsErrors`，但残留一条时 `pass` 仍为 false，`errors[]` 全量保留。
- 术语：`residual`（判定白名单模块）≠ `residuals`（adapt 残留文件）。
