# cases 登记册（apk2hap 已完成的 S 档切片）

> 本文件由案例产物与实测命令生成，**只读登记**：数字均来自 `cases/<id>/case.json`、`golden.json`、`README.md`
> 与 `node cli/case.ts --case <id> --refs /mnt/d/Project/legado-with-MD3/.refs --json` 的实际输出，不含估算。
> 采集：2026-11-23（首版）；**复核：2026-11-23 逐条重读 26 个 case 的 `case.json` / `golden.json`，
> 场景数与断言项数与首版完全一致**（并发崩溃未改动已入库切片）。
> 收录范围：`cases/` 下除 `js-ts`、`js-ts-yoga`、`legado` 三个既有非 JVM 案例、以及共享桩库 `_shared-stubs`
> （见文末 ④）之外的全部已完成切片；`cast-syntax-store` 正在重做，**不计入**本表与统计。

## 登记表

| case id | 上游入口 | 闭包 files/loc | 场景数 | 断言项数 | fidelity | adapt 残留 | ROI autoLines/setupCost | diff 阶段 | 备注 |
|---|---|---|---|---|---|---|---|---|---|
| `ai-chat-repository` | `data/repository/AiChatRepository.kt`（135） | 6 / 471† | 13 | 13 | 100% | 0 | 1 / 566 ✗ | 否 | 缩根 `--root app`；9 个边界 stub |
| `ai-sse-utils` | `data/repository/ai/AiSseUtils.kt`（121） | 14 / 2167‡ | 11 | 11 | 100% | 0 | 74 / 1216 ✗ | 否 | 扣 tools 污染 2 条 359 行；18 stub |
| `ai-task-manager` | `domain/usecase/AiTaskManager.kt`（145）+ AiArtifact（36）+ AiArtifactGateway（24） | 3 / 205‡ | 10 | 32 | 100% | 0 | 未测 | 否 | 扣 tools 污染 2 条 40 行；4 stub |
| `book-image-file-store` | `help/book/BookImageFileStore.kt`（223）+ coupled BookExtensions（748） | 2 / 971‡ | 16 | 36 | 100% | 0 | 未测 | 否 | repo 级 autoConvertible 13.1% < 15% |
| `book-knowledge-repository` | `data/repository/BookKnowledgeRepository.kt`（142） | 4 / 582‡ | 12 | 13 | 100% | 0 | 0 / 463（÷197≈2.35）✗ | 是 | 缩根；含 diff 阶段 |
| `cache-download-repository` | `model/cache/CacheDownloadRepository.kt`（108） | 9 / 3552‡ | 9 | 9 | 100% | 0 | 0 / 366 ✗ | 否 | 扣 tools 污染 3 条 347 行 |
| `cache-download-state-store` | `model/cache/CacheDownloadStateStore.kt`（162）+ CacheDownloadModels（77） | 2 / 239‡ | 10 | 11 | 100% | 0 | 未测 | 否 | 最早样板（2 文件参照物） |
| `check-book-content-quality-usecase` | `domain/usecase/CheckBookContentQualityUseCase.kt`（188） | 11 / 2466‡ | 13 | 34 | 100% | 0 | 17 / 391（÷278≈1.41）✗ | 是 | 缩根；含 diff 阶段 |
| `concurrent-rate-limiter` | `help/ConcurrentRateLimiter.kt`（140）+ ConcurrentException（8）+ NoStackTraceException（17） | 5 / 1590‡ | 13 | 13 | 100% | 0 | 0 / 327 ✗ | 否 | include 3/165 + coupled 2/1425 |
| `coroutine` | `help/coroutine/Coroutine.kt`（254）+ ActivelyCancelException（12）+ LogUtils（148，coupled） | 3 / 414‡ | 12 | 18 | 100% | 0 | 未测 | 否 | 扣 tools 污染 4 条 352 行 |
| `default-manga-reader-session` | `data/repository/manga/DefaultMangaReaderSession.kt`（447） | 4 / 655‡ | 12 | 27 | 100% | 0 | 19 / 586（÷620≈0.95）✗ | 是 | 缩根；含 diff 阶段 |
| `latest-chapter-scheduler` | `model/LatestChapterTaskScheduler.kt`（126） | 1 / 126‡ | 10 | 17 | 100% | 0 | 未测 | 否 | 扣 tools 污染 1 条 29 行 |
| `manga-export-writer` | `data/repository/manga/MangaExportWriter.kt`（142） | 1 / 142‡ | 12 | 33 | 100% | 0 | 未测 | 否 | 单文件闭包 |
| `okhttp-utils` | `help/http/OkHttpUtils.kt`（202）+ StrResponse（89） | 15 / 1939‡ | 18 | 18 | 100% | 0 | 0 / 1151 ✗ | 否 | 缩根；19 个边界 stub |
| `progress-manager` | `help/glide/progress/ProgressManager.kt`（107） | 5 / 1277† | 11 | 32 | 100% | 0 | 17 / 324 ✗ | 否 | include 3/134 + coupled 2/1143 |
| `read-aloud-audio-store` | `help/readaloud/playback/ReadAloudAudioStore.kt`（157） | 7 / 1939† | 12 | 37 | 100% | 0 | 2 / 575 ✗ | 否 | 扣 tools 污染 2 条（README 口径 7 文件） |
| `read-bookmark-delegate` | `ui/book/read/ReadBookmarkDelegate.kt`（187）+ ReaderBookmarkState（60）+ ReaderBookmarkBadge（41） | 11 / 5513‡ | 12 | 15 | 100% | 0 | 58 / 971 ✗ | 否 | 缩根；tools 污染 0 |
| `read-record-alias-delegate` | `ui/book/read/ReadRecordAliasDelegate.kt`（104）+ readRecord 实体 3（33/24/16） | 8 / 1936‡ | 12 | 15 | 100% | 0 | 3 / 432 ✗ | 否 | 缩根；tools 污染 0 |
| `reader-session` | `model/ReaderSession.kt`（138）+ `data/entities/BookProgress.kt`（21） | 4 / 2870‡ | 11 | 13 | 100% | 0 | 0 / 304 ✗ | 否 | coupled 含 ReadBook 2196 |
| `regex-cast-store` | `help/readaloud/cast/RegexCastRuleStore.kt`（317）+ CastPoolModels（67） | 9 / 1892‡ | 11 | 13 | 100% | 0 | 未测 | 否 | package-complete 会膨胀到 366 文件 |
| `resolve-bookshelf-conflict-usecase` | `domain/usecase/ResolveBookshelfConflictUseCase.kt` | 13 / 4668† | 12 | 14 | 100% | 0 | 1 / 616 ✗ | 否 | include 3/339 + coupled 10/4329 |
| `rss-repository` | `data/repository/RssRepository.kt`（160） | 18 / 5840‡ | 18 | 18 | 100% | 0 | 1 / 642 ✗ | 否 | 缩根；tools 污染 0 |
| `rule-big-data-help` | `help/RuleBigDataHelp.kt` | 8 / 2481† | 12 | 31 | 100% | 0 | 2 / 470 ✗ | 否 | include 3/227 + coupled 5/2254 |
| `translation-cache-repository` | `data/repository/TranslationCacheRepositoryImpl.kt`（193） | 9 / 2574‡ | 10 | 10 | 100% | 0 | 3 / 554 ✗ | 否 | 扣 tools 污染 11 条 736 行 |
| `translation-manager` | `model/translation/`（包） | 10 / 3017† | 14 | 36 | 100% | 0 | 21 / 603 ✗ | 否 | include 4/336 + coupled 6/2681 |
| `whole-book-page-coordinator` | `ui/book/read/pageestimate/`（7 文件包） | 10 / 1649‡ | 12 | 32 | 100% | 0 | 56 / 658 ✗ | 否 | 扣 tools 污染 3 条 599 行 |

**列口径**

- **闭包 files/loc**：取 `closure-report.json`（或 `closure-min.json`）的 `totals`，**扣掉被 `--root` 索引进来的
  `tools/arkts-port/cases/*/stubs/*` 条目**（备注列给出扣除量，‡ 标记）；无报告的 5 条取各自 README 范围节记载（† 标记）。
- **fidelity**：`verify-fidelity --json` 的 `fidelityPct`（本次全部 100%，`missingScenarios=0`）。
- **adapt 残留**：`out/case/<id>/adapt-report.json` 的 `residuals.length`（本次全部 0）。
- **ROI**：README「ROI 实测」节的 `autoLines / setupCost`；✗ = `autoLines ≥ setupCost` 不成立（未通过切片级 ROI）；
  `未测` = 该切片未跑 `transcribe-pack`，README 无 ROI 节，本表不填估算值。
- **diff 阶段**：`case.json` 的 stages 是否含 `diff`（含则 stage 数为 6，计数 `pass=6`）。

## ① 统计汇总

| 指标 | 值 | 来源 |
|---|---|---|
| 登记 case 数 | **26** | `cases/*/case.json` |
| 总场景数 | **318** | 各 `golden.json` 的 `length` |
| 总断言项数 | **551** | 各 `golden.json` 的 `pages.length` 求和 |
| 全 PASS | **26/26** | `case.ts --json` 的 `pass=true` |
| 含 diff 阶段 | **3** | stages 含 `diff`（`pass=6`） |
| fidelity 100% | **26/26** | `verify-fidelity` |
| adapt 残留 0 | **26/26** | `adapt-report.json` |
| ROI 实测条目 | **19/26**（其中通过 **0** 条） | README ROI 节 |
| ROI 未测条目 | **7** | 无 transcribe-pack 记录 |

逐条实测命令（可复算）：

```bash
cd /mnt/d/Project/legado-with-MD3/tools/arkts-port
node cli/case.ts --case <id> --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 180000 --json
```

实测汇总：26 条 case.ts 退出码全为 0，counts 全为 `{fail:0, warn:0, skip:0}`（23 条 `pass=5`、3 条 `pass=6`）。

本轮复核另抽样实测 3 条（不做全量重跑，避免与并行编译抢资源）：`ai-task-manager` `pass=true` `{pass:5}`、
`book-knowledge-repository` `pass=true` `{pass:6}`、`reader-session` `pass=true` `{pass:5}`；fidelity 分别为
32/32、13/13、13/13，与表内数字一致。

## ② 证据边界（统一声明）

以上 fidelity 100% 证明的是「**TS 转写与各 case 手写 stub 的语义逐项一致**」，**不等于**与原 Android 实现等价：

1. golden 全部由 `--manual-extractions` 的内联替身驱动（协程 `launch`/`StateFlow`、Room 实体与 DAO、okhttp3、gson、
   `android.util.Log`/`Base64`、文件系统等），替身语义与真实运行时不同（同步 vs 异步调度、内存 vs 落盘、
   假流 vs 冷流 collect 等）。每条 case 的 README「证据边界 / stub 语义声明」节是它的适用面。
2. L6b 类门禁（lint / reachability / build）全绿只说明「能编译、能装」，不得反推 L6a 行为等价；本表 fidelity 一列才是等价证据。
3. 本表不含真机、真实网络、真实 Room SQL、真实 SAF/文件落盘、真并发/取消的验证结论。

## ③ 已知阻塞（未进 `cases/`，只有 `.refs/b2` 闭包产物）

| 切片 | 阻塞现状（证据） |
|---|---|
| `save-marking-usecase` | `closure-min.json`：**19 文件 / 2183 行**（include 7 / 808 行，coupled 12 / 1375 行 = 63%），耦合面是 8 个 rule 实体 + `BookMarking`/`BookMarkingGateway` + `FileDocExtensions`(439)/`UriExtensions`(360)/`StringExtensions`(209)；`.refs/b2/save-marking-usecase` 下**无 case 目录、无 golden、无 harness** → 未进入 L2a。入口 `SaveMarkingUseCase.kt` 仅 147 行，stub 面（含 gson/MessageDigest/Mac/Uuid）大于转写面 |
| `ai-image-repository` | `closure-min.json`：**20 文件 / 2720 行**（include 9 / 1182 行，coupled 11 / 1538 行），外部面为 okhttp3 全家（`Response`/`MediaType`/`RequestBody`/`Headers`）、`java.util.Base64`、`suspendCancellableCoroutine`，另有 `AiModels`(480)/`StrResponse`(89)/`GsonExtensions`(234)；**无 golden / harness**，未进 L2a |
| `book-source-repository` | `closure-min.json`：**18 文件 / 6155 行**，coupled **15 / 5748 行（93%）**——`ReadBook`(2196)、`AppDatabase`(489)、`BookSourceDao`(419)、`BookSource`(334)、`BaseSource`(352)、`AudioPlay`(481)、`NetworkUtils`(304)；include 仅 3 文件 / 407 行。触 Room/DAO/数据库/播放器，边界比重过高，**无 golden / harness**，未进 L2a |

三条均未产出 `case.json`，因此不在上表与统计内。解封方向：缩根重抽闭包，或先把 DB / 播放器 / 网络边界改成可注入契约再重估。

`cast-syntax-store` 属于**在制重做**：目录内目前只有 `harness/`、`src/`、`stubs/`、`manual-extractions.json`，
**缺 `case.json` / `golden.json` / `README.md`**，尚不可复跑，故不计入登记与统计。

## ④ 共享桩库 `_shared-stubs`（不计入 case 数）

`cases/_shared-stubs/` 不是某个切片的私有桩，而是**可被任意 case 引用的语义替身库**：调度顺序、虚拟时间、取消、
互斥、事务回滚、内存表读写都有真实可观测行为，不只用来骗过编译。

| 目录 | 用途 |
|---|---|
| `coroutines/` | `kotlinx.coroutines` / `.sync` / `.flow` 替身：虚拟时钟 + 就绪队列 + `Job`/`Deferred`、`launch`/`async`/`delay`/`withContext`、`Mutex`/`withLock`、`Flow`/`StateFlow` |
| `room/` | `androidx.room` 注解（编译期）+ `io.legado.app.stub.room` 运行时（`MemoryTable` 真实内存表、`StubRoomDatabase` 快照事务回滚；DAO 由 case 侧手写实现委托） |
| `gson/`、`okhttp/`、`hutool/` | 第三方符号替身（`com.google.gson.*`、`okhttp3.*`、`cn.hutool.core.codec.Base64`），与上游同签名的 Java/Java 桩，供含这些依赖的切片编译与取值 |
| `selftest/` | 10 个场景的自测 harness + 固定 `golden.json`，用来钉死上面这些替身自身的行为 |
| `README.md` | 支持矩阵（API / 语义 / 可观测点 / 未覆盖），以及引用方式与自测复跑命令 |

**引用方式**：case 的 `manual-extractions.json` 里用外部 `stub` 字段指向
`../../../_shared-stubs/<dir>/<file>.kt`（路径相对该 `manual-extractions.json` 所在目录解析），
而不是把桩复制进闭包——闭包保持干净、桩只有一份。

**当前状态（2026-11-23 核对）**：`coroutines/`、`room/`、`gson/`、`okhttp/`、`hutool/`、`selftest/` 已落盘；
**尚无 case 接入**（全仓 `manual-extractions.json` 未见 `_shared-stubs` 引用）；`selfcheck/` 目录本次核对时不存在。
官方 README 另记两点注意：`stub` 路径必须相对 `manual-extractions.json` 目录解析；
不要直接对 `cases/_shared-stubs` 整目录跑 `gen-golden`（会把未完成库一起编译，已在 `gson/JsonCodec.java` 上踩到非法 Unicode 转义），
自测应只镜像 `coroutines/ room/ selftest/` 三个目录。

---

`‡` 闭包值取自闭包报告 `totals` 并扣除 `tools/` 污染条目；`†` 闭包值取自该 case README 的范围节。
