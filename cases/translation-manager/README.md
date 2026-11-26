# case: translation-manager（S 档切片：章节翻译任务管理）

> **证据边界**：golden 由 **10 个最小替身**驱动 —— `kotlinx.coroutines`（`Dispatchers` + `withContext` 直通）、
> `kotlinx.coroutines.flow`（`StateFlow`/`MutableStateFlow`/`update`）、`org.koin.core.component`
> （`KoinComponent` + 按类型全名注册的 `inject()`）、`androidx.annotation.Keep`、`Book`/`BookChapter`、
> `TranslationSettings`、`TranslationSettingsGateway`、`BookHelp`、`Coroutine`（排队 + `drain()` 同步执行）、
> `TranslateChapterUseCase`（行为由 script 注入）。
> 它证明的是「TS 转写与**该替身语义**逐项一致」，**不等于**与原 Android 实现（真实协程调度、
> StateFlow 并发/背压、Koin 容器与作用域、真实 UseCase 的分块/重试/缓存策略）等价。

## 范围

| 项 | 值 |
|---|---|
| 入口 | `app/src/main/java/io/legado/app/model/translation/TranslationManager.kt`（202 行） |
| 闭包 | `minimal`：抽 14 文件 → **3b 删 4 个 `tools/` 路径后 10 文件**（include 4 / 336 行；coupled 边界 6 / 2681 行） |
| 闭包内文件 | `TranslationManager.kt`(202)、`TranslationChapterState.kt`(35)、`TranslationCacheGateway.kt`(70)、`TranslationCache.kt`(29) |
| 边界（不进闭包） | `Book.kt`(515)、`BookChapter.kt`(179)、`BookHelp.kt`(1147)、`TranslateChapterUseCase.kt`(576)、`Coroutine.kt`(254)、`TranslationSettingsGateway.kt`(10) |
| 边界 stub | **10 个**（`stubs/`，只经 `--manual-extractions` 内联 content 落到 `.src-manual`） |
| 场景 | 14 个 / 36 项（无缓存、有缓存、原文缺失、缓存挡住启动、正常启动、重复启动去重、onProgress 透传、onThinkingChanged 双态、失败带 message、失败空 message 回落、删缓存、清单章状态、清全部、targetLanguage 透传） |
| 转写产物 | `src/store.ts`（`TranslationManagerStore`） |
| 期望数字 | fidelity **100%（36/36 项、14/14 场景）**；adapt 残留 **0**；diff needsReview **0** |

### 3b：`extract-closure` 抽出的 4 个 `tools/` 路径

首次抽取报 `totals={files:14, include:8, coupled:6}`，其中 4 个 include 是**别的 case 的 stub 文件**
（索引把 `kotlinx.coroutines.*` 解析到了 `tools/arkts-port/cases/*/stubs/*.kt`）：

```
tools/arkts-port/cases/ai-task-manager/stubs/kotlinx_coroutines.kt        (64)
tools/arkts-port/cases/ai-task-manager/stubs/kotlinx_coroutines_flow.kt   (24)
tools/arkts-port/cases/coroutine/stubs/kotlinx_coroutines.kt             (295)
tools/arkts-port/cases/reader-session/stubs/kotlinx_coroutines_flow.kt    (47)
```

按循环表 3b 全部删除后，闭包 = **10 文件**（与派工的 `closureFiles=10` 一致），未超 20 上限。
`.extract-closure-manifest.json` 仍记录删除前的 8 条（工具产物，未手改）；真实闭包以目录内容为准。

## 复现

```bash
node cli/case.ts --case translation-manager --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 180000 --json
# 期望 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

单步（从 `tools/arkts-port` 起跑）：

```bash
node cli/extract-closure.ts --root /mnt/d/Project/legado-with-MD3 \
  --entry app/src/main/java/io/legado/app/model/translation/TranslationManager.kt \
  --out ../../.refs/b2/translation-manager/closure-min \
  --report ../../.refs/b2/translation-manager/closure.json --minimal-closure --json
# 3b：删掉 closure-min/tools
node cases/translation-manager/prepare.mjs --refs ../../.refs
node cli/gen-golden.ts --lang jvm --src ../../.refs/b2/translation-manager/closure-min \
  --main ../../.refs/b2/translation-manager/closure-min/Main.kt \
  --manual-extractions cases/translation-manager/manual-extractions.json \
  --out ../../.refs/b2/translation-manager/golden --json
node --experimental-strip-types cases/translation-manager/src/replay.ts > ../../.refs/b2/translation-manager/actual.json
node cli/verify-fidelity.ts --golden cases/translation-manager/golden.json \
  --actual ../../.refs/b2/translation-manager/actual.json --json
node cli/adapt-arkts.ts --src cases/translation-manager/src/store-only \
  --out ../../.refs/b2/translation-manager/ets --ets \
  --report ../../.refs/b2/translation-manager/adapt-report.json --fail-on-residual
node cli/diff-gate.ts --before cases/translation-manager/src/store-only \
  --after ../../.refs/b2/translation-manager/ets --json
```

## ROI 实测（切片级判据）

| 量 | 实测 | 来源 |
|---|---|---|
| `autoLines` | **21** | `transcribe-pack --json` → `summary.autoLines` |
| `agentLines` | 277 | 同上 |
| `blockedLines` | 0 | 同上 |
| `manualPointCount` | **6** | 同上 `summary.manualPoints`（5 个 agent-slot + 1 个 input） |
| `harnessLines` | **313** | `wc -l harness/Main.kt` |
| `stubCount` | **10** | `manual-extractions.json` 的 `stubs` 条目数（10 个 stub 文件 / 164 行） |
| `closureFiles` | **10** | 3b 后实际目录文件数（coupled 6 个只登记不落盘） |
| `blockedFiles` | 0 | `summary.blockedFiles` |

```
setupCost = harnessLines + 20 × stubCount + 15 × manualPointCount
          = 313 + 20×10 + 15×6 = 313 + 200 + 90 = 603
autoLines (21) ≥ setupCost (603) ?  →  不成立
closureFiles (10) ≤ 20           ?  →  成立
```

**结论：本切片不通过切片级 ROI（21 ≪ 603），按 decision-rules 应转人写移植。**
这也是第 4 条同类实测反例（rate-limiter 0/327、progress-manager 17/324、cache-download 27/253、
translation-manager 21/603）：闭包越大、边界越多，`20 × stubCount` 涨得比 `autoLines` 快。
本次仍按派工把管道跑通，产出的是 **harness / golden / fidelity 基线证据**，不是自动转写收益的证据。
系数 20 / 15 仍未校准（decision-rules §5），本条沿用「系数未校准」标注。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `7749dbf6d76e41b16a84c65ac2e837aeead9e5526a7527acfad3d89b3cb1294f` |
| `actual.json` | `7749dbf6d76e41b16a84c65ac2e837aeead9e5526a7527acfad3d89b3cb1294f` |
| `harness/Main.kt` | `5bb3a38464991b0bfca4fdd952499d1e381b74dc83e66966429fdb489506e750` |
| `manual-extractions.json` | `56e957a355cc76d73c8932d98833bfb5f004bf34d81e0444b26fc73850c854bd` |
| `prepare.mjs` | `cdda0ec4dc4c4acf0de2be3ff773594b96c578511cf4712b61f1bd7ec6b1549b` |
| `case.json` | `f6712f119755d4ebe2b03d5025aed73848b8ead3ba598616b12a2216022c6c96` |
| `src/store.ts` | `faba83528b43d51a2a6247ec7214bb024ae990108ffffcdfbad48b43e77d9002` |
| `src/replay.ts` | `e13423e561d565e1ff92d47708189c169fb44cb579c6ee63147fdce6c2c4f2ec` |
| `src/store-only/store.ts` | `faba83528b43d51a2a6247ec7214bb024ae990108ffffcdfbad48b43e77d9002`（= store.ts） |

`golden.json` 与 `actual.json` 字节相同（36 项全等）；`prepare.mjs` 校验 10 个 `stubs/*.kt` 镜像
与 `manual-extractions.json` 内联 content 一致，防两处漂移。

## 映射清单（`arkts-query --android <符号> --json`）

闭包内符号（本切片真正要转写的平台面）：

| 符号 | 命中数 | 归类 | 处置 |
|---|---|---|---|
| `java.util.concurrent.ConcurrentHashMap` | 0 | **unmapped** | ArkTS 用 `Map<string, ...>`，手写 |
| `kotlinx.coroutines.Dispatchers` | 0 | **unmapped** | 无对应；手写异步 |
| `kotlinx.coroutines.withContext` | 0 | **unmapped** | 同上 |
| `kotlinx.coroutines.flow.MutableStateFlow` | 0 | **unmapped** | 手写状态容器 |
| `kotlinx.coroutines.flow.StateFlow` | 0 | **unmapped** | 同上 |
| `kotlinx.coroutines.flow.update` | 0 | **unmapped** | 同上 |
| `org.koin.core.component.KoinComponent` | 0 | **unmapped** | 无对应；手写依赖注入 |
| `org.koin.core.component.inject` | 0 | **unmapped** | 同上 |
| `androidx.annotation.Keep` | 1 | **manual-only**（`none/manual-only`） | 纯标记注解，直接去掉 |
| `java.io.File` | 2 | **mapped**（`symbol/inferred` + `method/inferred`） | `fileIo` |

**风险**：本切片 10 个平台符号里只有 1 个有机械映射（`java.io.File`），8 个 unmapped、1 个
manual-only —— ArkTS 侧几乎全靠手写，这是 ROI 不通过的直接原因。

## 语义要点（TS 侧必须一致的六处）

1. **key 与查表**：`bookUrl + "#" + chapterIndex`；`getChapterTaskStateFlow` 只在
   `status ∈ {Translating, Thinking}` 时返回 flow，否则 null（`takeIf`）。
2. **启动三道闸**：已有 active flow → 返回**同一实例**（不再排队）；缓存已存在 → null；原文缺失 → null。
   顺序不能调换。
3. **`onTranslateStarted` 不是同步回调**：`startTranslation` 只把它交给 UseCase，真正调用发生在
   协程体里（s5 `started=0`，s7 `startedAfterDrain=1`）。
4. **onThinkingChanged 只在 active 时改状态**：非 active 原样返回（s8）。
5. **终态后按值移除**：`remove(key, taskFlow)` 等价于「映射仍指向该 flow 才删」，所以
   `clearChapterState` 先删掉映射后，协程体开头 `get(key) ?: return` 直接返回、状态停在 Translating（s12）。
6. **失败文案回落**：`error.message ?: "Translation failed"`（s9 得 `boom`，s10 得默认文案）。

## 未验证

- 真实协程调度（`Coroutine.async` 的 scope/取消/异常传播）与 `withContext(Dispatchers.IO)` 的线程切换。
- 真实 `StateFlow` 的并发/背压/订阅语义；替身只有 `value` + `update`。
- 真实 Koin 容器（作用域、模块覆盖、`inject()` 的解析时机）——替身按类型全名注册。
- 真实 `TranslateChapterUseCase` 的分块、重试、缓存命中与 `PartialTranslationAssembler` 行为。
- 真实文件系统语义（替身用 `Map` 模拟缓存文件）。
- `.ets` 只过 `adapt-arkts` 结构适配（0 残留、diff needsReview 0），**未跑** lint-arkts /
  reachability-probe / build-hap：本 case 不含 `--harmony-project`，产物未接入工程。
