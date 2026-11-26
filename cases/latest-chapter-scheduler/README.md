# case: latest-chapter-scheduler（S 档切片）

> **证据边界（先读这条）**：golden 由 **同步协程替身**（`kotlinx.coroutines` 的 `CoroutineScope / launch / Job / CompletableDeferred / Dispatchers / runBlocking` 最小实现）驱动，
> 调度器本身（`LatestChapterTaskScheduler`）是真实源码、未改一行。
> 它证明的是「TS 转写与**该替身语义**下的调度表行为逐项一致」，**不等于**与原 Android 实现（真实 `Dispatchers.IO` 并发、真实协程取消）等价：
> 替身把启动/恢复做成单线程同步，真机上 `cancel` 与 `onTaskFinished` 的时序在别的线程，本 case 没有验证真实并发竞争。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/model/LatestChapterTaskScheduler.kt`（**126 行**，单文件） |
| 闭包 | `minimal`：**1 文件 / 126 行**（`closureMode=minimal`） |
| 边界 stub | 1 个：`kotlinx.coroutines`（内联 227 行替身，只经 `--manual-extractions` 的 `content` 落到 `.src-manual`） |
| 场景 | 10 个 / 17 项（同步完成、挂起 running、pending 替换、cancel(key)、cancelIf、运行中异常、pending 提升后异常、成功不触发 onError、block 内重入 submit、cancelAll） |
| 转写产物 | `src/store.ts`（调度表语义 + 协程 runtime 端口）；`src/replay.ts` 是等价 harness（generator 驱动，不进 adapt 判定） |
| 期望数字 | fidelity **100%（17/17 项、10/10 场景、missingScenarios=0）**；adapt 残留 **0**；`case.ts` counts `{pass:5,warn:0,fail:0,skip:0}` |

## 复现

```bash
cd /mnt/d/Project/legado-with-MD3/tools/arkts-port
node cli/case.ts --case latest-chapter-scheduler --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 120000 --json
# 期望 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

单步（与 case.json 五阶段一致）：

```bash
node cases/latest-chapter-scheduler/prepare.mjs --refs /mnt/d/Project/legado-with-MD3/.refs
node cli/gen-golden.ts --lang jvm --src /mnt/d/Project/legado-with-MD3/.refs/b1/latest-chapter-scheduler/closure-min \
  --main /mnt/d/Project/legado-with-MD3/.refs/b1/latest-chapter-scheduler/closure-min/Main.kt \
  --manual-extractions cases/latest-chapter-scheduler/manual-extractions.json --out out/case/latest-chapter-scheduler/golden --json
cd cases/latest-chapter-scheduler/src && node --experimental-strip-types replay.ts > /tmp/actual.json && cd -
node cli/verify-fidelity.ts --golden cases/latest-chapter-scheduler/golden.json --actual /tmp/actual.json --json
node cli/adapt-arkts.ts --src cases/latest-chapter-scheduler/src/store-only --out out/case/latest-chapter-scheduler/ets \
  --ets --report out/case/latest-chapter-scheduler/adapt-report.json --fail-on-residual
```

闭包重建（新增/同步上游时）：`node cli/extract-closure.ts --root /mnt/d/Project/legado-with-MD3 --entry app/src/main/java/io/legado/app/model/LatestChapterTaskScheduler.kt --out <refs>/b1/latest-chapter-scheduler/closure-min --report <refs>/b1/latest-chapter-scheduler/closure-min.json --minimal-closure --json`。

⚠️ 工具仓库已是工作区内的**实体副本**（不再是符号链接），以仓库根为 `--root` 时 `extract-closure` 会把 `tools/arkts-port/cases/<别案>/stubs/*.kt` 当项目源码带进闭包（`closure-min.json` 里 `files=2 / loc=155`，第 2 个文件是 `tools/arkts-port/cases/regex-cast-store/stubs/kotlinx_coroutines.kt` 的**索引假阳性**）。
实际转写闭包是 **1 文件 / 126 行**；`prepare.mjs` 每轮清掉 `closure/tools`、`closure/cases` 与 `closure/stubs`，golden 只编译 `app/.../LatestChapterTaskScheduler.kt` + 内联协程替身 + harness。重建闭包后务必先跑 prepare 再产 golden。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `09ae4de918cac1e22ab7bc6308c5ef68fdce6cbb3d8938543a33036cd171273f` |
| `src/store.ts` | `fc5a90b27824d737edb566d2071ed5f4e6bdb5e965d7343afa3f0a123286f481` |
| `harness/Main.kt` | `49e62627633f52dc412a43eaaeca2703f7dd75951a30daa6dc2f612dc78f5866` |
| `stubs/kotlinx_coroutines.kt` | `9274ca18873bb08b2a6a1d8f923eefb2c8b20eacde0a237931d77adcfe55ded8` |

## 语义要点（TS 侧必须一致的三处）

1. **pending 只保留最后一个**：同 key 运行中再 submit 会替换 pending，并把被替换的 deferred 以 `CancellationException("Replaced by a newer chapter task")` 取消（`s3`：old=cancelled，new 在 gate 完成后自动接续执行）。
2. **cancel 先摘条目再取消**：`cancel(key)` 先 `entries.remove`，再取消 pending 与 running job；因此 running 的 finally 回调 `onTaskFinished` 找不到条目、不会把 pending 提升起来（`s4`：after 后 state 为空，log 停在 `c1`）。
3. **onError 只走失败路径**：正常完成与取消都不调用 `onError`（`s6`/`s7` 记录 `errors`，`s8` 为空）；成功后条目立即清理，`stateOf` 回落 `run=false|pending=false`。

## 未验证与风险

- **并发语义未验证**：替身是单线程同步调度；真实 `Dispatchers.IO` 下 `submit`/`cancel`/`onTaskFinished` 可能交错，锁内启动与 finally 的先后、取消竞争本 case 都没有覆盖。
- **协程替身是近似的**：`Job.cancel` 只恢复该 job 当前挂起点（`OnceContinuation` 防重复恢复），没有真实协程的父子 Job、异常聚合与结构化并发；`Deferred.isCancelled` 对「异常完成」也返回 true（对齐 kotlinx 的 Job 语义），TS 侧按同一口径转写。
- **runtime 端口是转写取舍**：`scope.launch(...)` 的四段 try/catch/finally 在 TS 里由 `LaunchCompletion` 四个回调表达、挂起/恢复交给 `CoroutineRuntime`（replay 用 generator 实现），属于平台边界替换，不是逐行等价。
