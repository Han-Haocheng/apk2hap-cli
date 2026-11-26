# case: check-book-content-quality-usecase（S 档半自动切片）

> **证据边界**：golden 由 5 个手写边界 stub 驱动（`kotlinx.coroutines` 的 `ensureActive`、4 个实体、2 个 DAO、
> `WebBook` 抓取替身、`BookHelp`）。它证明「TS 转写与**该替身语义**逐项一致」，
> **不等于**与原 Android 实现等价：真实网络抓取、真实目录解析、真实 Room 查询都在证据范围外。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/domain/usecase/CheckBookContentQualityUseCase.kt`（188 行） |
| 闭包 | `minimal`：**11 文件 / 2466 行**（include 4 = 295；coupled 7 = 2171），closureSha256 `5f06403ace1d632459a493d7675436e25b08bef8bd48629deb624a1efbbe5fe7` |
| 闭包 root | `--root <repo>/app` 缩根（本次实测闭包里 `tools/` 泄漏 = 0） |
| 边界 stub | 5 个（109 行）：`kotlinx.coroutines` / `entities_book` / `dao_BookSourceDao` / `webbook_WebBook` / `bookhelp_BookHelp` |
| 场景 | 13 个 / 34 项（命中统计、章节数不足、无可检测章节、单章失败、目录失败、书源缺失、正文清洗、区间解析 8 组、关键词计数、来源名回退、进度阶段、多本书、tocUrl 分支） |
| 转写产物 | `src/store.ts`（278 行）、`src/replay.ts`（274 行） |
| 期望数字 | fidelity **100%（34/34、13/13、MISSING 0）**；adapt 残留 **0**；diff 漂移全 0；case.ts `pass=true counts={pass:6,warn:0,fail:0,skip:0}` |

## 复现

```
# 0) 闭包（一次性）
cd tools/arkts-port
node cli/extract-closure.ts --root /mnt/d/Project/legado-with-MD3/app \
  --entry src/main/java/io/legado/app/domain/usecase/CheckBookContentQualityUseCase.kt \
  --out /mnt/d/Project/legado-with-MD3/.refs/b2/check-book-content-quality-usecase/closure-min \
  --report /mnt/d/Project/legado-with-MD3/.refs/b2/check-book-content-quality-usecase/closure-min.json --json

# 1) 全链路（prepare → golden → replay → fidelity → adapt → diff）
node cli/case.ts --case check-book-content-quality-usecase --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 180000 --json
```

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `770460013bbfc9647bbb3a426eab66c22a383cfae6ea955f0f3e5f4bad1b88bf` |
| `actual.json` | `90fe0016185f4a921951615b103b3aa26f7dcf95cb2f3e5cec2625e90f3b31a9` |
| `src/store.ts` | `e385fcc0b97236c3b6f81106cfc384001b839c7a64652e8595f52d530eec8584` |
| `src/replay.ts` | `b4af498f4a485f7a4b5d899fda34d94d207948ab09de71bdac87648cf6c2cc2e` |
| `harness/Main.kt` | `f6049369adfde3f4e139dd614e18059d9cf337bb2ae7e751e084e8f14d636de6` |

## 边界 stub

| 文件 | 行 | 替身语义 |
|---|---|---|
| `stubs/kotlinx_coroutines.kt` | 6 | `CoroutineContext.ensureActive()` 空实现（取消不参与断言） |
| `stubs/entities_book.kt` | 39 | `Book/BookChapter/BookSource/SearchBook` 的最小字段集 + `SearchBook.toBook()` |
| `stubs/dao_BookSourceDao.kt` | 10 | `getBookSource(origin)` + 空 `BookChapterDao`（构造参数占位） |
| `stubs/webbook_WebBook.kt` | 39 | 三个静态抓取入口换成可编程钩子（目录/正文/书籍信息 + 失败注入） |
| `stubs/bookhelp_BookHelp.kt` | 15 | `io.legado.app.help.book.BookHelp.getDurChapter`（纯 FQN 引用，见下） |

**工具发现**：`GetChapterContentUseCase` 里 `io.legado.app.help.book.BookHelp.getDurChapter(...)` 是 **FQN 内联引用**，
`extract-closure` 明确不解析 inline FQN（`--help` 的「限制」节），所以该符号没进 `unresolved`、也没进
`manualExtractions`——直到 kotlinc 报 `unresolved reference 'help'` 才暴露，需人工补第 5 个 stub。这是 3b 类之外的
第二个已知盲区：**FQN 内联引用不进闭包报告**。

## L3 平台符号映射（`arkts-query --android`）

| 符号 | 命中 | 登记类 |
|---|---|---|
| `kotlinx.coroutines.ensureActive` | 0 | manual |
| `io.legado.app.model.webBook.WebBook` | 0 | manual |
| `io.legado.app.data.entities.Book` | 0 | manual |
| `io.legado.app.data.entities.BookChapter` | 0 | manual |
| `io.legado.app.data.entities.SearchBook` | 0 | manual |
| `io.legado.app.data.dao.BookSourceDao` | 0 | manual |
| `io.legado.app.help.book.BookHelp` | 0 | manual |

mapped 0 / manual 7 / blocked 0。本切片命中的全是工程内自有符号与协程原语，等价映射表里没有对应项。

## ROI（切片级，非工程级 13.1%）

| 指标 | 值 |
|---|---|
| autoLines / agentLines / blockedLines | 17 / 251 / 0 |
| agentSlots / manualPoints / rules / symbols | 5 / 6 / 4 / 7 |
| setupCost（stub 109 + harness 282）÷ 转写 278 行 | ≈ 1.41 —— **系数未校准**，仅作量级参考，不参与门禁 |
| 成本结构 | 算法密度高（区间解析 + 清洗 + 计数占主体），stub 只是被动的实体/抓取替身，替身成本远低于主体 → 比薄转发仓储（ROI≈2.35）划算 |

## 语义要点（易错处）

1. **两个「排除」分支有先后**：先看 `chapterSpec` 里的最大数字是否超过目录长度 →「章节数不足」；
   再看解析结果是否为空 →「没有可检测的章节」。`"9-12"` 配 3 章会落在第一个分支（实测踩过）。
2. **单章失败 ≠ 排除**：正文抓取异常只跳过该章（`sampledChapterCount` 不增），只有「采样数>0 且命中数=0」才 `excluded=true`。
3. **整本失败也不算排除**：目录拉取异常走 `getOrElse`，`excluded=false` + `errorMessage`，避免瞬时错误误杀书源。
4. **`ifBlank` 回退**：`originName` 全空白时 `sourceName` 用 `origin`；`bookKey` 恒为 `origin:bookUrl`。

## 未验证 / 风险

1. `WebBook` 三入口换成钩子：真实规则解析、网络重试、缓存、并发限流全部未覆盖；`Book`/`BookChapter` 只保留被引用的字段，
   其余 500+ 行实体逻辑（`Book.kt` 515 行、`WebBook.kt` 509 行）不在证据内。
2. `ensureActive()` 空实现：真实取消只会在循环守卫抛出 `CancellationException`，本 case 不验证取消时序。
3. `cleanContent` 的两个正则与 Kotlin 的 `Regex` 在 Unicode 空白集合上可能有差异；样本只用 ASCII 空白，未做全字符集对拍。
