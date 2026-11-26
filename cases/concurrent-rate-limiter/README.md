# case: concurrent-rate-limiter（S 档切片：并发限速）

> **证据边界**：golden 由三个最小替身驱动 —— `BaseSource`（只留 `concurrentRate` / `getKey()`，真实文件 352 行且 Android 平台耦合）、
> `AnalyzeUrl.ConcurrentRecord`（内嵌 data class 四字段，上游 1054-1072 行）、`kotlinx.coroutines.delay`（改成抛 `VirtualDelay` 的可观测挂起）。
> 它证明「TS 转写与**该替身语义**逐分支一致」，不等于与真实协程调度、真实 BaseSource 等价；`synchronized` 在 TS 侧由单线程顺序等价替代，
> ArkTS 侧仍需真实互斥/调度（未验证）。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/help/ConcurrentRateLimiter.kt`（140 行）+ `exception/ConcurrentException.kt`（8）+ `exception/NoStackTraceException.kt`（17） |
| 闭包 | `minimal`：**5 文件**（include 3 文件 / 165 行；coupled 2 文件 / 1425 行 = `BaseSource.kt`、`AnalyzeUrl.kt`，未复制进闭包） |
| 边界 stub | 3 个（`BaseSource`、`AnalyzeUrl.ConcurrentRecord`、`kotlinx.coroutines.delay`），只经 `--manual-extractions` 内联 content 落进 `.src-manual` |
| 场景 | 13 个（解析 次数/间隔、单值 1/N、非法值不建记录、非法值保留旧记录、首次访问、限额内自增、超限延迟、间隔后重置、限速关闭、fetch 解析回退、更新保留 time/frequency、withLimit 双入口、companion map 跨实例共享） |
| 转写产物 | `src/concurrentRateLimiter.ts`（228 行）+ `src/replay.ts`（153 行） |
| 期望数字 | fidelity **100%（13/13 项、13/13 场景）**；adapt 残留 **0** |

## 复现

```bash
node cli/case.ts --case concurrent-rate-limiter --refs /mnt/d/Project/legado-with-MD3/.refs --json
# 实测 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

前置（闭包不在库里，由 refs 提供）：`extract-closure --root <legado> --entry app/src/main/java/io/legado/app/help/ConcurrentRateLimiter.kt --out ${refs}/b2/concurrent-rate-limiter/closure-min --minimal-closure`。

## ROI 实测（decision-rules §3，工具=transcribe-pack summary）

| 项 | 值 | 来源 |
|---|---|---|
| closureFiles | **5**（include 3 + coupled 2） | extract-closure `totals.files` |
| autoLines | **0** | transcribe-pack `summary.autoLines`（agentLines 146 / auto 0 文件 / agent 3 文件） |
| harnessLines | **177** | `harness/Main.kt` 实测行数（pack 按 basename 排除 Main.kt，故不计 autoLines） |
| stubCount | **3** | manual-extractions `stubs` |
| manualPointCount | **6** | transcribe-pack `summary.manualPoints` |
| setupCost | 177 + 20×3 + 15×6 = **327** | 公式 harnessLines + 20×stub + 15×manualPoint |
| 准入判定 | **未通过**：0 ≥ 327 为假 | `autoLines ≥ setupCost` 且 `closureFiles ≤ 20`（后者满足） |
| 硬限制 | 不触发 | blockedFiles 0、无 JNI/反射/原生依赖、UI 文件 0%（闭包无 UI） |

**口径说明（供裁决，不自改判据）**：
1. `summary.autoLines` 只在 `kind∈{symbol,method}∧automation∈{measured,inferred}` 命中 Android 等价映射时计数；本切片只有 `java.util.concurrent.ConcurrentHashMap` 一条 androidApi 且 **unmapped**，纯 Kotlin 逻辑因此全落在 agent 槽，autoLines 必然为 0。
2. 同一公式对**已入库**的 S 档样板（`cases/cache-download-state-store`，同 refs `s2/closure-min`）实测：autoLines 27、harness 98、stub 1、manualPoints 9 → setupCost 253，同样**不通过**。即该系数组合会否掉所有纯 Kotlin S 档切片，符合 decision-rules §5「系数是初值，首次实跑后必须校准」的场景，**本报告按未校准口径标注：系数未校准**。

## 映射清单（arkts-query --android，逐符号实测）

| 平台符号 | 用途 | 查询结果 | 类别 |
|---|---|---|---|
| `java.util.concurrent.ConcurrentHashMap` | companion 记录表 `concurrentRecordMap` | n=0 | unmapped |
| `System.currentTimeMillis()` | 记录时间戳 / 判定间隔 | n=0 | unmapped |
| `Thread.sleep(ms)` | `getConcurrentRecordBlocking` 等待 | n=0 | unmapped |
| `synchronized(record)` | 计数器自增/重置的互斥 | n=0 | unmapped |
| `kotlinx.coroutines.delay(ms)` | `getConcurrentRecord` 挂起等待 | 同名无行；最近似 `android.os.Handler` postDelayed→setTimeout（architecture/inferred） | manual-only（近似，不可套用） |
| `Throwable.fillInStackTrace()` | `NoStackTraceException` 去栈 | n=0 | unmapped |

- **mapped**：0 条（闭包内无命中 `measured/inferred` 的 Android 等价映射）。
- **manual-only**：查询命中的近似行 2 条 `android.os.HandlerThread→—`、`androidx.work.Worker→—`，都不属于本切片的符号，登记为「有映射但不可用，需人工」。
- **unmapped**：6 条（上表）。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `9484af26079fb65ae8ebf4f7e0f2a31502d4f67a40285af84e73792b0d7be8a7` |
| `actual.json` | `cd67a6fdb3d6fd34a1979d49165d9ec7930efb5205d825c11b16de3fee4c3bca` |
| `harness/Main.kt` | `f368a7ac50702023e5b015ea9c15f6248775ec18d252a6e963f75dece5eebfb8` |
| `manual-extractions.json` | `a3078727341867092582bc4e2802f6355dad80e14d69c88ba4699347874817f7` |
| `src/concurrentRateLimiter.ts` | `1376b277d678fa7f647b8291a23da54a265fb8bbaeeed8109a39dcfbc8bf88aa` |
| `src/replay.ts` | `7913270fa83739558f587ff6636cca251dd9acb88b3c5118b5bd3f85694af389` |
| `stubs/BaseSource.kt` | `d10c1d43b5b471dc75cb492c5990e2913ca35d460887b297d6a6211e2fd972dd` |
| `stubs/AnalyzeUrlConcurrentRecord.kt` | `c43b85856c89c5e0e95863bd5fada8f6f0b72773f689bc219c382e692c8e2b29` |
| `stubs/kotlinx_coroutines_delay.kt` | `ca37be0e9a9126da97ed8c47efba44b4800ca6541a6cf924ca50f6eb06e73619` |

## 语义要点（TS 侧必须与原实现一致）

1. `updateConcurrentRate` 解析失败**保留旧记录**（不重置 time/frequency）；无旧记录时保持无记录（`map.compute` 返回 null = 删除）。`"0/5"`、`"5/0"`、`"7/"` 都走 NumberFormatException 分支，`"/8"` 走 `toInt()` 分支。
2. `fetchStart` 首次访问返回 `frequency=1` 的新记录且**不判定限额**；后续在 `now < time+interval` 时按 `frequency < accessLimit` 自增，否则算出 `waitTime = nextTime - now` 抛 `ConcurrentException`。
3. `now >= nextTime` 时**重置 time 并把 frequency 置 1**（不是 0）；`s8` 用 20ms 实睡跨过 5ms 间隔来钉死该分支。

## 未验证风险

- ArkTS 侧的真实并发：`synchronized`、`Thread.sleep`、`ConcurrentHashMap` 三者都是 unmapped，`adapt-arkts` 残留为 0 只代表「没有规则可自动改」，不代表 ArkTS 已有等价互斥；跨线程语义需人工设计与真机验证。
- `delay` 替身只用于 golden；ArkTS 需 `@ohos.taskpool`/async 调度，本 case 未验证真实等待与取消。
