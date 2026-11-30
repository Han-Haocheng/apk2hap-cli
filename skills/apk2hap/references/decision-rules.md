# 判定与门线细则

> **两种运行形态**：发布态 `apk2hap <cmd> …`（npm 安装；`--version` 第二行是构建 sha；能否对到上游看 `--version --json` 的 `build.pushed`——本地/未推送提交可能查无此提交）；源码树开发态等价 `node cli/<cmd>.ts …`（参数不变）。本页命令默认给发布态写法。

适用范围：判断「能不能自动转、要不要继续、门禁是否通过」时先读本文件；命令参数见 [commands.md](commands.md)，分层契约见 [../docs/modules.md](../../docs/modules.md)。

## 自动转写准入（切片级 ROI）
15% 的本意是「别为省一点力气去搭整套管道」，但**工程级平均百分比**会掩盖分布：legado 工程级 13.1%，而 modules/book 66.1%、app 10.8%，一刀切会连 66% 的模块一起否掉；门线粒度也对不上——analyze scope 级的 `autoConvertiblePct` 被用来决定「某个切片做不做」；且启动成本随切片缩小（S 档实测 9 文件/1,892 行与 2 文件/239 行的闭包都能跑到 fidelity 100%）。因此改为切片级准入：
1. **工程级 `verdict=low` 不再等于停止**：它只表示工程整体机械化低，必须逐切片评估；工程级百分比只作背景值，不作停止条件。
2. **候选来源**：`triage-boundary --closure-size`（按 `closureLoc` 升序），不用「模块机械化率」排序。
3. **ROI 判据**（逐切片）：`autoLines` = 闭包内 `kind∈{symbol,method}` 且 `automation∈{measured,inferred}` 的 import/调用行数（UI/Compose 文件不计入，它们本来就要重写）；`setupCost = harnessLines + 20 × stubCount + 15 × manualPointCount`；准入 `autoLines ≥ setupCost`，且 `closureFiles ≤ 20`。
4. **硬限制**（任一不满足即不自动转）：闭包内 `blockedFiles > 0`；闭包含 JNI/反射/原生依赖；UI 文件占闭包 > 50%。
5. **系数是初值**：`20`（每个 stub 折算行）与 `15`（每个 manualPoint 折算行）是估计值，第一次实跑后必须校准并把校准记录写在本节；未校准时报报告标注「系数未校准」。

## 覆盖率数字的计量口径
以下三条为本项目裁决口径，术语不可改写（既定口径）；只描述覆盖率怎么算，不再承担准入门槛。
- **单位是代码行**：门线比 `autoConvertiblePct`，分母是 `totalLoc`（参与统计的总行数），不是文件数；文件级与行级会得出相反结论，禁止用文件比例替代。
- **输入必须收敛**：分母必须是 detect-stack scope 收敛后的结果，即 `port --stages analyze` 或 `analyze-coupling --scoped`（同源，内部把 `scope.modules` / `scope.excluded` 落到 `--include` / `--exclude`）；未带 scope 的独立 `analyze-coupling` 不作为门线依据。
- **冲突以 port 为准**：两个命令跨门线给出相反结论时，以 `port` 的闸门口径为准（已内置 scope 与 fail-closed），并把差异记进报告，不自行挑更好看的数字。

## 退出码
- 0 可继续；1 执行/产物写入失败；2 判不了（route=null / candidates 非空）；5 有 external 路线；6 无 external 且全部不可迁移。
- 优先级 **2>1>5>0>6**；5 先于 6；6 的前提是无 external；SKIP 不算通过，`report.pass` 要求无 FAIL、无 SKIP、至少一个 PASS/WARN。
- **0 不等于无阻塞**：部分模块 blocked 仍取 0，必须读 `blockers` 与 `out/logs/stack/verdict.json`，逐条登记并交代后续处置；5/6 的 blockers 也必须人工可见（`../docs/contracts/gate-exit-codes.md` §2.3）。
- 2：补 `--src` / `--stack-input` 或人工确认候选路线；打印含 requiresHuman 与 candidates，不得绕过。
- 5：按打印的 route 与 handoff 包路径交接，执行前读完 `handoff.json` 全部 limits（port 摘要只打印前 3 条，见 `apk2hap-cli/docs/contracts/handoff-pack.md` §2.4）；不要在 `port` 里硬转。
- 6：明确终止，不写代码、不试图绕过。
- `--skip-stack-gate` 仅调试（stderr 与摘要提示已跳过），常规流程不得使用。
- **`case` / 编排器的 0/1/2/3 四档**（`src/exit-codes.ts`；`EXIT_NOT_READY = 3`）：0 = 全 PASS/WARN（只允许 optional stage SKIP）；1 = 有 FAIL；2 = 用法或环境错误（未知 case、未知 stage、参数不合法，以及 `APK2HAP_CODE_ROOT` 之类环境配错——stderr 给完整原因 + 「已尝试」路径清单）；3 = 无 FAIL 但**非 optional** stage 因外部前置缺失 SKIP（缺 refs/sdk/hvigor、占位符未解析等）。
- 四档判据：`apk2hap case --case <id> --stage all --json` 后看 `pass`、`counts.fail`、`skippedNonOptional` 与 `skipReason`；3 既不等于通过，也不是工具故障，补前置重跑；同名 3 在 `adapt-arkts`（残留未清零）、`gen-golden`（两次输出不同）、`diff-gate`（needs-review）是各自工具的专用语义，不跨工具套用。

## 映射与槽位
- 映射命中 ≠ 自动完成：`kind` / `automation` 只决定 mapped / manual。
- `kind=none` 与 `manual-only` 都归 manual；`architecture` 保留人工槽；它们都不是 `blocked`。
- `blocked` 只来自闭包里的 blocked 文件/槽（JNI、动态反射、平台耦合文件、测试源集）。
- `residual`（栈判定白名单模块）≠ `residuals`（adapt 残留文件），按各自报告上下文读。

## golden 与 UI
- 无 golden 不采信；已有 golden 重跑临时 `--out` 比 sha256，不一致视为失效、重产。`gen-golden` exit 4 = 缺 harness；exit 3 = 两次输出不同。
- UI 先组件后模板；模板只给页面骨架与调用点，不生成组件内部实现；先套模板会把组件调用内联进骨架、返工放大。
- L6b 编译/可达全绿不能反推 L6a 等价；行为等价只由 fidelity 100% 且无 MISSING 证明。
- `verify-fidelity` 的空集（`NO_ITEMS`：totalItems=0，两边都没有可比对 item，或 `--items` 过滤后为空）默认 **exit 1 判不通过**——0 项可比 ≠ 全部一致，不能当等价证明；只有显式 `--allow-empty` 才 exit 0（JSON `"allowEmpty": true`），报告里仍要写明「等价性未证明」。有缺失场景/结构差异时该 flag 不放行。
