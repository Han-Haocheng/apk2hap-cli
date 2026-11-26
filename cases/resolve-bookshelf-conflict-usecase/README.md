# case: resolve-bookshelf-conflict-usecase（S 档切片：加入书架冲突处理）

> **证据边界**：golden 只覆盖**用例编排 + 字段搬运 + 目录缺失时的两种相反策略**。
> 五处替身：① 仓库/书源仓库/换源用例全是内存替身；② `WebBook` 的抓取换成 harness 注入的函数
> （不联网、不跑 JS 规则）；③ `withContext(Dispatchers.IO)` 直通当前线程，不建模调度；
> ④ `Book`/`BookChapter` 只保留闭包读写到的字段；⑤ `BookMigration.migrateInto` **被转写但 harness 不驱动**
> —— 它依赖的 `getDurChapter`/`getDisplayTitle`/`ContentProcessor` 三处章节标题归一化语义未建模。

## 范围

| 项 | 值 |
|---|---|
| 入口 | `app/src/main/java/io/legado/app/domain/usecase/ResolveBookshelfConflictUseCase.kt`（139 行） |
| 闭包 | `minimal`：**13 文件 / 4668 行**（include 3 / 339 行；coupled 边界 10 / 4329 行） |
| 闭包内文件 | `ResolveBookshelfConflictUseCase.kt`(139)、`BookMigration.kt`(117)、`BookType.kt`(83) |
| 边界（不进闭包） | `Book.kt`(515)、`BookChapter.kt`(179)、`BookRepository.kt`(277)、`BookSourceRepository.kt`(216)、`ChangeBookSourceUseCase.kt`(249)、`BookExtensions.kt`(748)、`BookHelp.kt`(1147)、`ContentProcessor.kt`(417)、`WebBook.kt`(509)、`AppLog.kt`(72) |
| 边界 stub | **12 个**（`stubs/`，只经 `--manual-extractions` 内联 content 落到 `.src-manual`） |
| 场景 | 12 个 / 14 项（无旧书插入、有旧书全量复制、选项全关、chapters=null 加载、共存拉取失败降级、迁移空目录抛、迁移拉取失败抛带 cause、迁移委托 changeTo、迁移无旧书插入、无书源、tocUrl 非空跳过详情、order 补位） |
| 转写产物 | `src/store.ts`（`ResolveBookshelfConflictUseCaseStore` + `copyMigratableFieldsTo`/`migrateInto`/`removeType`） |
| 期望数字 | fidelity **100%（14/14 项、12/12 场景）**；adapt 残留 **0**；diff needsReview **0** |

### 3b 判定：缩根（不是删文件）

按要求先试缩根 `--root <repo>/app`：

```
totals {"files":13,"loc":4668,"include":3,"coupled":10}
unresolved ["kotlinx.coroutines.Dispatchers/external","kotlinx.coroutines.withContext/external"]
```

- 13 个路径**全部**是 `src/main/java/...`，**没有 `tools/` 路径** → 无需 3b 删文件。
- `unresolved` 只有 `kotlinx.coroutines.*`（`kind=external`），**没有任何 `kind=internal` 的跨模块符号**
  → 不触发「回退 `--root <repo>` + 3b」的条件。
- 结论：**走缩根，不回退**。闭包路径前缀因此是 `src/main/...`（相对 `app/`，不是相对仓库根）。

> 注意：缩根只能看见 `app/` 模块。本切片 13 个文件全在 `app` 内，所以安全；若切片依赖
> `:modules:book` 或 `:modules:rhino`，缩根会把那些文件当 external 静默漏掉——那时必须回退全仓库根。

## 复现

```bash
node cli/case.ts --case resolve-bookshelf-conflict-usecase --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 180000 --json
# 期望 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

单步（从 `tools/arkts-port` 起跑）：

```bash
node cli/extract-closure.ts --root /mnt/d/Project/legado-with-MD3/app \
  --entry src/main/java/io/legado/app/domain/usecase/ResolveBookshelfConflictUseCase.kt \
  --out ../../.refs/b2/resolve-bookshelf-conflict-usecase/closure-min \
  --report ../../.refs/b2/resolve-bookshelf-conflict-usecase/closure.json --minimal-closure --json
node cases/resolve-bookshelf-conflict-usecase/prepare.mjs --refs ../../.refs
node cli/gen-golden.ts --lang jvm --src ../../.refs/b2/resolve-bookshelf-conflict-usecase/closure-min \
  --main ../../.refs/b2/resolve-bookshelf-conflict-usecase/closure-min/Main.kt \
  --manual-extractions cases/resolve-bookshelf-conflict-usecase/manual-extractions.json \
  --out ../../.refs/b2/resolve-bookshelf-conflict-usecase/golden --json
node --experimental-strip-types cases/resolve-bookshelf-conflict-usecase/src/replay.ts \
  > ../../.refs/b2/resolve-bookshelf-conflict-usecase/actual.json
node cli/verify-fidelity.ts --golden cases/resolve-bookshelf-conflict-usecase/golden.json \
  --actual ../../.refs/b2/resolve-bookshelf-conflict-usecase/actual.json --json
node cli/adapt-arkts.ts --src cases/resolve-bookshelf-conflict-usecase/src/store-only \
  --out ../../.refs/b2/resolve-bookshelf-conflict-usecase/ets --ets \
  --report ../../.refs/b2/resolve-bookshelf-conflict-usecase/adapt-report.json --fail-on-residual
node cli/diff-gate.ts --before cases/resolve-bookshelf-conflict-usecase/src/store-only \
  --after ../../.refs/b2/resolve-bookshelf-conflict-usecase/ets --json
```

## ROI 实测（切片级判据）

| 量 | 实测 | 来源 |
|---|---|---|
| `autoLines` | **1** | `transcribe-pack --json` → `summary.autoLines` |
| `agentLines` | 280 | 同上 |
| `blockedLines` | 0 | 同上 |
| `manualPointCount` | **6** | 同上 `summary.manualPoints`（5 个 agent-slot + 1 个 input） |
| `harnessLines` | **286** | `wc -l harness/Main.kt` |
| `stubCount` | **12** | `manual-extractions.json` 的 `stubs` 条目数（12 个 stub 文件 / 225 行） |
| `closureFiles` | **13** | 缩根后实际目录文件数（coupled 10 个只登记不落盘） |
| `blockedFiles` | 0 | `summary.blockedFiles` |

```
setupCost = harnessLines + 20 × stubCount + 15 × manualPointCount
          = 286 + 20×12 + 15×6 = 286 + 240 + 90 = 616
autoLines (1) ≥ setupCost (616) ?  →  不成立
closureFiles (13) ≤ 20          ?  →  成立
```

**结论：本切片不通过切片级 ROI（1 ≪ 616），是本会话最差一档。** 闭包的平台面几乎全在边界后面
（10 个 coupled 文件、12 个 stub），闭包自身 3 个文件全是业务编排 —— 这类「纯编排用例」是 ROI
判据的天然盲区：它的价值在语义正确性，不在机械替换量。累计实测反例：rate-limiter 0/327、
progress-manager 17/324、cache-download 27/253、translation-manager 21/603、
read-aloud-audio-store 2/575、rule-big-data-help 2/470、**resolve-bookshelf-conflict-usecase 1/616**。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `f2895b141910bcad0dba04fd68f495a5797ffaddf45d859b1ba93b49c30a6530` |
| `actual.json` | `f2895b141910bcad0dba04fd68f495a5797ffaddf45d859b1ba93b49c30a6530` |
| `harness/Main.kt` | `08011dfa72fdeb4f6a227d45ca7700194a15ba6fba8506893633a6fb56f376e9` |
| `manual-extractions.json` | `bc70f012ec06c3f6248642801c07af588c0950839ba93d8e4f0ec5d3c6c2396f` |
| `prepare.mjs` | `b2c16750621edde70f0b0a2e977929e05596d60748f7e603e909e9ca5b37eff0` |
| `case.json` | `a363b791d50f508491166009a1a144ef18301f547ee6b636f4d83c8914d7f45c` |
| `src/store.ts` | `376aae2759fd452b4e3a96fa8aa9ea582c85b5bb8b4d84b291d9b9c1a32a5453` |
| `src/replay.ts` | `febdb95cdf4d0272d52b7d5c1addceeaa2bf521c1107a05bf3d8dc351b79db4d` |
| `src/store-only/store.ts` | `376aae2759fd452b4e3a96fa8aa9ea582c85b5bb8b4d84b291d9b9c1a32a5453`（= store.ts） |

`golden.json` 与 `actual.json` 字节相同（14 项全等）；`prepare.mjs` 校验 12 个 `stubs/*.kt` 镜像
与 `manual-extractions.json` 内联 content 一致。

## 映射清单（`arkts-query --android <符号> --json`）

闭包自身的平台面很薄（其余 10 个符号都是工程内边界，不是平台 API）：

| 符号 | 命中数 | 归类 | 处置 |
|---|---|---|---|
| `kotlinx.coroutines.Dispatchers` | 0 | **unmapped** | 手写异步 |
| `kotlinx.coroutines.withContext` | 0 | **unmapped** | 同上 |
| `androidx.annotation.IntDef` | 0 | **unmapped** | 纯标记注解，直接去掉 |
| `java.lang.IllegalStateException` | 0 | **unmapped** | ArkTS 用 `Error` 子类手写 |
| `java.lang.Throwable` | 0 | **unmapped** | 同上 |
| `java.util.HashMap` | 0 | **unmapped** | ArkTS 用 `Map` 手写 |
| `AppLog`/`Book`/`BookChapter`/`ReadConfig`/`ReplaceRule`/`BookRepository`/`BookSourceRepository`/`BookSource`/`ChangeBookSourceUseCase`/`ChangeSourceMigrationOptions`/`removeType`/`BookHelp`/`ContentProcessor`/`WebBook`（工程内边界） | — | **manual** | 非平台 API，按边界 stub 处理 |

**mapped / manual-only：本切片均为 0 条。** 6 个平台符号全 unmapped —— `autoLines=1` 就是这么来的。

## 语义要点（TS 侧必须一致的六处）

1. **共存 vs 迁移对「目录缺失」的反应相反**：共存 `runCatching` 降级（`getOrDefault(emptyList())`，
   照常插书、记 2 条日志）；迁移**必须抛** `BookTocUnavailableException`（先删旧书再重建目录是破坏性操作，
   宁可中止）。s5 vs s7 就是这个对照。
2. **两条日志**：`loadChapters` 失败先记「获取目录出错」再抛；`coexist` 捕获后再记
   「共存时获取目录失败，暂不写入目录」（`toast=true`）。所以 s5 是 2 条、s7 是 1 条。
3. **迁移有旧书 → 委托 `changeTo`，自己不再插书**（s8 `inserted=0`）；无旧书才走插入分支（s9）。
4. **共存只从旧书往新书搬勾选字段**，不碰旧书、不搬任何阅读记录（s2 `oldIntact=true`）。
5. **`wordCount` 的回填不受开关控制**：它判的是 `target.wordCount.isNullOrBlank()`（target 侧），
   所以选项全关时 s3 仍然 `wc=10万字`。
6. **`order` 只在等于 0 时补位**成 `getMinOrder()-1`（s12 `zero=4|nonzero=7`）；`notShelf` 位在任何
   分支前都先清掉（s1 `type=8`）。

## 未验证

- **`migrateInto` 未驱动**：它是换源方向的字段搬运，依赖 `getDurChapter`（章节名归一化）、
  `getDisplayTitle`（标题替换规则/简繁转换）、`ContentProcessor`（偏好与规则库）——这三处都没建模，
  所以 TS 里它只是结构对齐，**没有任何 golden 证据**。这是本切片最大的证据缺口。
- 真实 `WebBook` 抓取（JS 规则、请求、并发）与真实 `ChangeBookSourceUseCase.changeTo`（删旧书、
  搬缓存目录、阅读会话平移）。
- 真实 Room 仓库（`BookRepository` 的 SQL、事务、`getMinOrder` 的真实取值）。
- 真实协程调度与 IO 线程切换。
- `.ets` 只过 `adapt-arkts`（0 残留、diff needsReview 0），**未跑** lint-arkts / reachability-probe /
  build-hap：本 case 不含 `--harmony-project`，产物未接入工程。
