# case: rule-big-data-help（S 档切片：书源/RSS 规则变量文件存储）

> **证据边界**：golden 只覆盖**文件布局 + 读写/删除语义 + 失效清理**。
> 五处替身：① `appCtx.externalFiles` 指向临时目录（路径从不打印）；② TS 侧文件系统是内存 `MemFs`；
> ③ `FileUtils` 是边界 stub，但**按真实实现建模**（`getPath` 纯拼接、`createXxx` 按需 mkdirs、
> `delete(file, deleteRootDir=false)` 删子项保目录）——唯一未建模的是 `deleteResolveEBUSY` 的
> 「先改名再删」workaround（对可观察结果无影响）；④ `withContext(Dispatchers.IO)` 直通当前线程，
> 不建模调度；⑤ `appDb.bookDao/rssSourceDao.has` 换成内存集合。

## 范围

| 项 | 值 |
|---|---|
| 入口 | `app/src/main/java/io/legado/app/help/RuleBigDataHelp.kt`（145 行） |
| 闭包 | `minimal`：**8 文件 / 2481 行**（include 3 / 227 行；coupled 边界 5 / 2254 行） |
| 闭包内文件 | `RuleBigDataHelp.kt`(146)、`CryptoUtils.kt`(55)、`MD5Utils.kt`(26) |
| 边界（不进闭包） | `AppDatabase.kt`(489)、`ContextExtensions.kt`(495)、`FileExtensions.kt`(88)、`FileUtils.kt`(822)、`UriExtensions.kt`(360) |
| 边界 stub | **5 个**（`stubs/`，只经 `--manual-extractions` 内联 content 落到 `.src-manual`） |
| 场景 | 12 个 / 31 项（书变量落盘、null 删值、可空 key、has 前后、章节变量、章节 null、RSS 变量双 origin.txt、RSS null、三 getter 缺失、clearInvalid book、clearInvalid rss、空串 ≠ null） |
| 转写产物 | `src/store.ts`（`RuleBigDataHelpStore` + `Fs`/`Dao`/`Hasher` 类型） |
| 期望数字 | fidelity **100%（31/31 项、12/12 场景）**；adapt 残留 **0**；diff needsReview **0** |

### 3b 两种做法实测差异（本会话唯一一条用「缩根」的）

| 做法 | 命令 | 结果 |
|---|---|---|
| 删文件（前三条） | `--root <repo>` 然后 `rm -rf closure/tools` | 抽出 9~14 文件，其中 2~4 个是别的 case 的 `tools/arkts-port/cases/*/stubs/*.kt`；删完才回到目标数 |
| **缩根（本条）** | `--root <repo>/app`，entry 改 `src/main/java/...` | 一次抽出 **8 文件，0 个 `tools/` 路径，3b 完全不用执行** |

缩根的代价：① 闭包内路径前缀变成 `src/main/...`（与仓库相对路径不同，README/命令里要跟着改）；
② 扫描范围只剩 `app/`，跨模块边界（`:modules:book`、`:modules:rhino`）看不见——本切片不涉及，但
涉及模块间依赖的切片不能用缩根。

## 复现

```bash
node cli/case.ts --case rule-big-data-help --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 180000 --json
# 期望 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

单步（从 `tools/arkts-port` 起跑）：

```bash
node cli/extract-closure.ts --root /mnt/d/Project/legado-with-MD3/app \
  --entry src/main/java/io/legado/app/help/RuleBigDataHelp.kt \
  --out ../../.refs/b2/rule-big-data-help/closure-min \
  --report ../../.refs/b2/rule-big-data-help/closure.json --minimal-closure --json
node cases/rule-big-data-help/prepare.mjs --refs ../../.refs
node cli/gen-golden.ts --lang jvm --src ../../.refs/b2/rule-big-data-help/closure-min \
  --main ../../.refs/b2/rule-big-data-help/closure-min/Main.kt \
  --manual-extractions cases/rule-big-data-help/manual-extractions.json \
  --out ../../.refs/b2/rule-big-data-help/golden --json
node --experimental-strip-types cases/rule-big-data-help/src/replay.ts \
  > ../../.refs/b2/rule-big-data-help/actual.json
node cli/verify-fidelity.ts --golden cases/rule-big-data-help/golden.json \
  --actual ../../.refs/b2/rule-big-data-help/actual.json --json
node cli/adapt-arkts.ts --src cases/rule-big-data-help/src/store-only \
  --out ../../.refs/b2/rule-big-data-help/ets --ets \
  --report ../../.refs/b2/rule-big-data-help/adapt-report.json --fail-on-residual
node cli/diff-gate.ts --before cases/rule-big-data-help/src/store-only \
  --after ../../.refs/b2/rule-big-data-help/ets --json
```

## ROI 实测（切片级判据）

| 量 | 实测 | 来源 |
|---|---|---|
| `autoLines` | **2** | `transcribe-pack --json` → `summary.autoLines` |
| `agentLines` | 198 | 同上 |
| `blockedLines` | 0 | 同上 |
| `manualPointCount` | **11** | 同上 `summary.manualPoints`（10 个 agent-slot + 1 个 input） |
| `harnessLines` | **205** | `wc -l harness/Main.kt` |
| `stubCount` | **5** | `manual-extractions.json` 的 `stubs` 条目数（5 个 stub 文件 / 152 行） |
| `closureFiles` | **8** | 缩根后实际目录文件数（coupled 5 个只登记不落盘） |
| `blockedFiles` | 0 | `summary.blockedFiles` |

```
setupCost = harnessLines + 20 × stubCount + 15 × manualPointCount
          = 205 + 20×5 + 15×11 = 205 + 100 + 165 = 470
autoLines (2) ≥ setupCost (470) ?  →  不成立
closureFiles (8) ≤ 20          ?  →  成立
```

**结论：本切片不通过切片级 ROI（2 ≪ 470）。** 累计实测反例：rate-limiter 0/327、
progress-manager 17/324、cache-download 27/253、translation-manager 21/603、
read-aloud-audio-store 2/575、**rule-big-data-help 2/470**。系数 20 / 15 仍未校准（decision-rules §5）。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `bfb15b5c0ec3578340f75428d89f4c307983ed303308a1b3277751d027f63e64` |
| `actual.json` | `bfb15b5c0ec3578340f75428d89f4c307983ed303308a1b3277751d027f63e64` |
| `harness/Main.kt` | `a7165467e20fa5031cc8603e4a4a239de352571af715b949d36f6198b92a80d3` |
| `manual-extractions.json` | `82aa27336e8a75360f14a884c56a4e340c8380336f67475277ea4c35aecab02f` |
| `prepare.mjs` | `62b237ab62249767688ae87f8fa4c32561efb7d97ab3a3bf2e78a9bd31704853` |
| `case.json` | `db400c1ae54a44bd234f3073f533ac9fde922e5ef9d25348cab80e73e00dde3e` |
| `src/store.ts` | `6d0508ba26956e45c760e290e7bd04f4597b835d1370f4e78a148bda5f297bd4` |
| `src/replay.ts` | `269dc7908d3f551aefdd0cb30c1eaaeb2932a326a25cda8efd49a7e4e1641dbf` |
| `src/store-only/store.ts` | `6d0508ba26956e45c760e290e7bd04f4597b835d1370f4e78a148bda5f297bd4`（= store.ts） |

`golden.json` 与 `actual.json` 字节相同（31 项全等）；`prepare.mjs` 校验 5 个 `stubs/*.kt` 镜像
与 `manual-extractions.json` 内联 content 一致。

## 映射清单（`arkts-query --android <符号> --json`）

| 符号 | 命中数 | 归类 | 处置 |
|---|---|---|---|
| `java.io.File` | 2 | **mapped**（`symbol/inferred` → `fileIo`；`method/inferred` → `fileIo.writeSync(fd, buffer)`） | 可机械替换 |
| `java.io.InputStream` | 1 | **mapped**（`method/inferred` → `fileIo.readSync(fd, buffer)`） | 可机械替换（仅 CryptoUtils 用） |
| `kotlinx.coroutines.Dispatchers` | 0 | **unmapped** | 手写异步 |
| `kotlinx.coroutines.withContext` | 0 | **unmapped** | 同上 |
| `splitties.init.appCtx` | 0 | **unmapped** | ArkTS 用 AbilityContext 手写 |
| `java.security.MessageDigest` | 0 | **unmapped** | ArkTS `cryptoFramework` 手写 |
| `javax.crypto.Mac` | 0 | **unmapped** | 同上 |
| `cn.hutool.core.codec.Base64` | 0 | **unmapped** | 手写（`util.Base64Helper`） |
| `kotlin.io.encoding.Base64` | 0 | **unmapped** | 同上 |
| `appDb`/`externalFiles`/`getFile`/`FileUtils`/`inputStream`（工程内边界） | — | **manual** | 非平台 API，按边界 stub 处理 |

**manual-only：本切片查询集内 0 条。** 9 个平台符号里 2 个 mapped、7 个 unmapped。

## 语义要点（TS 侧必须一致的六处）

1. **目录布局**：`externalFiles/ruleData/{book,rss}`，三级 md5（书 / 章节或链接 / 键）嵌套；
   `bookUrl.txt` 与 `origin.txt` **只在缺失时写**，第二次 put 不覆盖。
2. **可空 key**：`getBookVariable(bookUrl, key=null)` 与 `key=""` 落到同一个 md5（`orEmpty()`），
   所以 put 空串 key 之后用 null 能读回。
3. **value=null 与 value="" 不同**：null 删值文件（`deletePath(..., true)`）；空串落一个空文件，
   `get` 返回 `""` 而不是 null。
4. **RSS 双 origin.txt**：`rss/<md5origin>/origin.txt` 存 origin，`rss/<md5origin>/<md5link>/origin.txt`
   存 link；删值只删值文件，两份 origin 都留着。
5. **clearInvalid 用 File 重载**：`FileUtils.delete(File)` 的 `deleteRootDir` 默认 **false** ——
   删掉目录内容但**保留目录本身**（s10/s11 的 `dropDir=true|dropChildren=0` 就是这个）；
   而三个 put 的 null 分支用 String 重载，默认 **true**。
6. **清理判据**：有 `bookUrl.txt`/`origin.txt` 才读内容问 DAO；没有标记文件的目录直接清空；
   顶层散落文件也删。

## 未验证

- 真实 Android 存储（`getExternalFilesDir` 的路径与权限、EBUSY、并发写）；TS 侧是内存 `MemFs`。
- `deleteResolveEBUSY` 的「改名再删」workaround 未建模（对可观察结果无影响）。
- 真实协程调度与 IO 线程切换（`withContext(Dispatchers.IO)` 直通）。
- 真实 Room `BookDao.has` / `RssSourceDao.has` 的 SQL 与事务；替身是内存集合。
- `MD5Utils`/`CryptoUtils`：TS 侧换注入 `Hasher`（`node:crypto`），未验证与 JCA/hutool 字节级一致
  ——但键名 md5 只决定落盘路径，不进入任何输出，故对可观察行为无影响。
- `.ets` 只过 `adapt-arkts`（0 残留、diff needsReview 0），**未跑** lint-arkts / reachability-probe /
  build-hap：本 case 不含 `--harmony-project`，产物未接入工程。
