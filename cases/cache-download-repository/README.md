# case: cache-download-repository（S 档切片：缓存下载仓库）

> **证据边界（本切片最强的一条）**：入口 108 行几乎全是**委托编排**——闭包里只有 2 个真实 include 文件（`CacheDownloadRepository.kt` 108 行 + `NoStackTraceException.kt` 17 行），
> 其余 7 个依赖全部是 `coupled` 并被 7 个替身替换：`appDb`/BookChapterDao（Room）、`Book`/`BookChapter`/`BookSource`（Room 实体）、`BookHelp`（1147 行，文件系统+图片缓存）、`Coroutine`（协程包装）、`WebBook`（509 行，书源网络）、`Semaphore`/CoroutineScope/CoroutineStart。
> 因此 golden 只证明**入口自身的编排语义**：参数原样下传、委托目标的选择（`explicitDownload` 两个分支）、LAZY/DEFAULT 的延迟执行、以及两处 `NoStackTraceException` 的触发条件与文案。
> 它**不证明** BookHelp 的图片缓存正确性、WebBook 的取正文正确性、Room 查询行为。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/model/cache/CacheDownloadRepository.kt`（108 行） |
| 闭包 | `minimal`：extract-closure 报 **12 文件**（include 4 / coupled 8），其中 3 条是 `tools/arkts-port/cases/*/stubs/*` 历史 case 桩（被全工程扫描索引进来），**3b 已全部删除** → 实留 **9 文件**（include 2 + coupled 7），与派单实测 `closureFiles=9` 一致 |
| 边界 stub | **7 个**（entities / AppDatabase+Dao / BookHelp / Coroutine / WebBook / kotlinx.coroutines / sync.Semaphore），只经 `--manual-extractions` 内联 content 落进 `.src-manual` |
| 场景 | 9 个（章节查询参数下传、图片内容判定双分支、正文判定、图片缓存任务 LAZY→执行、缺正文失败、完整性失败、正文下载任务透传 semaphore、缓存任务、正文直取） |
| 转写产物 | `src/cacheDownloadRepository.ts`（336 行）+ `src/replay.ts`（129 行） |
| 期望数字 | fidelity **100%（9/9 项、9/9 场景）**；adapt 残留 **0**；case.ts `pass=true counts={pass:5,warn:0,fail:0,skip:0}` |

## 复现

```bash
node cli/case.ts --case cache-download-repository --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 300000 --json
# 实测 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

前置：`extract-closure --root <legado> --entry app/src/main/java/io/legado/app/model/cache/CacheDownloadRepository.kt --out ${refs}/b2/cache-download-repository/closure-min --minimal-closure`，随后按 3b 删除 `tools/` 路径。

## ROI 实测（decision-rules §3，工具=transcribe-pack summary）

| 项 | 值 | 来源 |
|---|---|---|
| closureFiles | **9**（3b 后；extract-closure 原始 `totals.files=12`） | extract-closure report |
| autoLines | **0** | transcribe-pack `summary.autoLines`（agentLines 105、auto 0 / agent 2 槽、blockedFiles 0、androidApis 0） |
| harnessLines | **166** | `harness/Main.kt` 实测行数（pack 按 basename 排除） |
| stubCount | **7** | `manual-extractions.stubs` |
| manualPointCount | **4** | transcribe-pack `summary.manualPoints` |
| setupCost | 166 + 20×7 + 15×4 = **366** | harnessLines + 20×stub + 15×manualPoint |
| 准入判定 | **未通过**：0 ≥ 366 为假 | `autoLines ≥ setupCost`；`closureFiles ≤ 20` 满足 |
| 硬限制 | 不触发 | blockedFiles 0；无 JNI/动态反射；UI 0% |

**口径说明（供裁决，不自改判据）**：本切片 `androidApis=0` —— 2 个 include 文件里没有任何 Android/JDK 符号命中映射表，全部依赖都是**工程内耦合符号**（appDb/BookHelp/WebBook…）。
`summary.autoLines` 对其结构性为 0，故该系数组合（20/15）在此必然判不过；与上两条切片同因，**系数未校准**（decision-rules §5）。判据与 golden 未改动。

## 映射清单（transcribe-pack androidApis + arkts-query 复核）

| 符号 | 用途 | 映射结果 | 类别 |
|---|---|---|---|
| `androidx.room.RoomDatabase` | `appDb` 的底层类型（coupled，未进 include） | `relationalStore.RdbStore`（symbol/measured） | **mapped（仅索引证据，本切片走 stub 未用）** |
| `kotlinx.coroutines.CoroutineScope` | 任务作用域参数 | arkts-query n=0 | unmapped |
| `kotlinx.coroutines.CoroutineStart` | LAZY/DEFAULT 起跑策略 | arkts-query n=0 | unmapped |
| `kotlinx.coroutines.sync.Semaphore` | 并发闸门（只透传） | arkts-query n=0 | unmapped |
| `kotlin.coroutines.CoroutineContext` | 上下文（只透传） | arkts-query n=0 | unmapped |

- **mapped**：1 条（RoomDatabase→RdbStore；但本切片通过 `appDb` 替身绕开，未真正使用该映射）。
- **manual-only**：**0** 条（pack `androidApis=0`，arkts-query 四个协程符号均 n=0）。
- **unmapped**：4 条（协程基础类型）+ 7 个工程边界符号（`appDb`、`Book`、`BookChapter`、`BookSource`、`BookHelp`、`Coroutine`、`WebBook`）全部以 stub 处理，见 `manual-extractions.boundarySymbols`。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `e3fe6a501c93484b66451da39285fb6d3fc501815e23f1a9b502c007ce96e6ba` |
| `actual.json` | `89598b27aa719fbdd1e22a4ef8830dd6d2bf097acce828a52f15c48a505908ff` |
| `harness/Main.kt` | `7fd5d32227aa3136f75e16dd7fd455db7d792779131716f84f57fd4319755c59` |
| `manual-extractions.json` | `8f568092a36b09d70159eddf65219dff5fd563d0a0b68ddaf74905db456dc46e` |
| `src/cacheDownloadRepository.ts` | `7ff58029d22844c6648a8f71c43fb867f14fc4154ed0508bd800038f57ff1c33` |
| `src/replay.ts` | `2c6cf0ff50fc81d69e04ed278dc339aaf926af421f280967a7e1ce5bf8d17e81` |
| `stubs/**`（7 文件聚合） | `20a26bbaf0062147a61f9472268c983573e3e12c0be8158ea47760467345160f` |

## 语义要点（TS 侧必须与原实现一致）

1. `hasImageContent(explicitDownload=true)` 走 `BookHelp.hasExplicitImageContent`，否则走 `hasImageContent`（s2 断言调用序，不是只断言返回值）。
2. `saveCachedImagesAwait`：`getContent` 返回 null **立即**抛「… 图片缓存未完成：缺少正文」，且**不再调用** `saveImages`（s5 的 calls 只有一条）。
3. 有正文时按 `saveImages(…, concurrency=1, onProgress, explicitDownload)` → `isChapterImageCacheComplete(book, chapter, failures)` 顺序调用；判定为假抛「… 图片缓存未完成」（s6）。
4. 三个 Task 入口的原起跑策略都是 `CoroutineStart.LAZY`：创建后 `executed=false`，只有被显式触发才跑；`downloadContentTask` 必须把 `semaphore` 原样透传给 `WebBook.getContent`（s7 `sem=true`）。

## 未验证风险

- 7 个依赖全是替身：`BookHelp`（图片缓存/文件系统）、`WebBook`（网络取正文）、Room DAO、真实 `Coroutine`（链式回调、取消、超时）行为均未进入证据面。
- 协程替身把 `async` 变成「LAZY 存起来 / DEFAULT 立即同步执行」，没有覆盖真实 Dispatchers、取消传播与异常回调（`onSuccess/onError`）。
- ArkTS 侧 `relationalStore` 替代 Room、taskpool 替代 Coroutine 都仍需设计；adapt 残留 0 只表示无可自动改写的规则命中。
