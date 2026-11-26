# case: read-aloud-audio-store（S 档切片：听书音频下载区）

> **证据边界（先读这条）**：golden 只覆盖**文件字节语义 + 状态流 + DAO 清单**，
> **完全没有建模真实音频管线** —— 不解码、不播放、不建时间轴、不碰 Media3/AudioTrack。
> 「音频」在这里只是一段字节和一个文件长度。另外四处替身：
> ① `appCtx.filesDir` 指向临时目录（路径从不打印）；② 文件系统在 TS 侧是内存 `MemFs`；
> ③ Kotlin `record()` 的 `System.currentTimeMillis()` 在 TS 侧换成注入的固定时钟（`createTime` 从不打印）；
> ④ 闭包 include 的 `MD5Utils` 在 TS 侧换成注入的 `Hasher`（replay 用 `node:crypto` 实现 md5 前 16 位），
> 因为哈希值只决定落盘目录、从不进入输出，所以对可观察行为无影响。

## 范围

| 项 | 值 |
|---|---|
| 入口 | `app/src/main/java/io/legado/app/help/readaloud/playback/ReadAloudAudioStore.kt`（157 行） |
| 闭包 | `minimal`：抽 9 文件 → **3b 删 2 个 `tools/` 路径后 7 文件**（include 4 / 268 行；coupled 边界 3 / 1671 行） |
| 闭包内文件 | `ReadAloudAudioStore.kt`(157)、`ReadAloudAudioDownload.kt`(30)、`CryptoUtils.kt`(55)、`MD5Utils.kt`(26) |
| 边界（不进闭包） | `AppDatabase.kt`(489，含 `appDb`)、`FileUtils.kt`(822)、`UriExtensions.kt`(360) |
| 边界 stub | **6 个**（`stubs/`，只经 `--manual-extractions` 内联 content 落到 `.src-manual`） |
| 场景 | 12 个 / 37 项（无声占位判定、downloadedFile 五种 null 来源、saveFrom 五种分支、进度分数、beginDownload 重置、update/finish、record+list+订阅、多章+空清单、删单章、批量删章、整本删、落盘再取回） |
| 转写产物 | `src/store.ts`（`ReadAloudAudioStore` + `Progress`/`Fs`/`Dao` 类型） |
| 期望数字 | fidelity **100%（37/37 项、12/12 场景）**；adapt 残留 **0**；diff needsReview **0** |

### 3b：`extract-closure` 抽出的 2 个 `tools/` 路径

```
tools/arkts-port/cases/ai-task-manager/stubs/kotlinx_coroutines_flow.kt   (24)
tools/arkts-port/cases/reader-session/stubs/kotlinx_coroutines_flow.kt    (47)
```

首抽 `totals={files:9, include:6, coupled:3}`，删除后闭包 = **7 文件**（与派工 `closureFiles=7` 一致）。
这是本会话**第三次**命中同一类问题（lead 已并入 #22）：JVM 索引把 `kotlinx.coroutines.*` 解析到别的
case 的 stub 文件。

## 复现

```bash
node cli/case.ts --case read-aloud-audio-store --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 180000 --json
# 期望 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

单步（从 `tools/arkts-port` 起跑）：

```bash
node cli/extract-closure.ts --root /mnt/d/Project/legado-with-MD3 \
  --entry app/src/main/java/io/legado/app/help/readaloud/playback/ReadAloudAudioStore.kt \
  --out ../../.refs/b2/read-aloud-audio-store/closure-min \
  --report ../../.refs/b2/read-aloud-audio-store/closure.json --minimal-closure --json
# 3b：删掉 closure-min/tools
node cases/read-aloud-audio-store/prepare.mjs --refs ../../.refs
node cli/gen-golden.ts --lang jvm --src ../../.refs/b2/read-aloud-audio-store/closure-min \
  --main ../../.refs/b2/read-aloud-audio-store/closure-min/Main.kt \
  --manual-extractions cases/read-aloud-audio-store/manual-extractions.json \
  --out ../../.refs/b2/read-aloud-audio-store/golden --json
node --experimental-strip-types cases/read-aloud-audio-store/src/replay.ts \
  > ../../.refs/b2/read-aloud-audio-store/actual.json
node cli/verify-fidelity.ts --golden cases/read-aloud-audio-store/golden.json \
  --actual ../../.refs/b2/read-aloud-audio-store/actual.json --json
node cli/adapt-arkts.ts --src cases/read-aloud-audio-store/src/store-only \
  --out ../../.refs/b2/read-aloud-audio-store/ets --ets \
  --report ../../.refs/b2/read-aloud-audio-store/adapt-report.json --fail-on-residual
node cli/diff-gate.ts --before cases/read-aloud-audio-store/src/store-only \
  --after ../../.refs/b2/read-aloud-audio-store/ets --json
```

## ROI 实测（切片级判据）

| 量 | 实测 | 来源 |
|---|---|---|
| `autoLines` | **2** | `transcribe-pack --json` → `summary.autoLines` |
| `agentLines` | 211 | 同上 |
| `blockedLines` | 0 | 同上 |
| `manualPointCount` | **13** | 同上 `summary.manualPoints`（12 个 agent-slot + 1 个 input） |
| `harnessLines` | **260** | `wc -l harness/Main.kt` |
| `stubCount` | **6** | `manual-extractions.json` 的 `stubs` 条目数（6 个 stub 文件 / 91 行） |
| `closureFiles` | **7** | 3b 后实际目录文件数（coupled 3 个只登记不落盘） |
| `blockedFiles` | 0 | `summary.blockedFiles` |

```
setupCost = harnessLines + 20 × stubCount + 15 × manualPointCount
          = 260 + 20×6 + 15×13 = 260 + 120 + 195 = 575
autoLines (2) ≥ setupCost (575) ?  →  不成立
closureFiles (7) ≤ 20          ?  →  成立
```

**结论：本切片不通过切片级 ROI（2 ≪ 575），且是本会话最差一档。** 自动面只有 2 行
（`ConcurrentHashMap` 类容器在这里换成 `java.io.File` 的一处 import/调用），主体 211 行全是
`agent` 槽；同时 `manualPoints=13` 让 `15×13` 一项就占 195。累计实测反例：
rate-limiter 0/327、progress-manager 17/324、cache-download 27/253、translation-manager 21/603、
**read-aloud-audio-store 2/575**。系数 20 / 15 仍未校准（decision-rules §5）。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `8dad176db2a00a5b655cb9bd16bacf59171051bebb023fbd48bec8b83019ea98` |
| `actual.json` | `8dad176db2a00a5b655cb9bd16bacf59171051bebb023fbd48bec8b83019ea98` |
| `harness/Main.kt` | `b9f9467e3d4fc88a355bcf44527dfb9e17be50e446abdf575ac725fff86ee88a` |
| `manual-extractions.json` | `6e10a6e05e76d382c83f758385ab9d4b353a8a22aeb43ff8079fe900a98ecdd8` |
| `prepare.mjs` | `339f82b76996a4c17da436d8a0f7af7df5d085cabe4a55d774443abbb1c3eb15` |
| `case.json` | `5d4ec351a1ff2717413d8f58a862f39557aef66518eed56d45144cedf41fbb9f` |
| `src/store.ts` | `ce7e57b6e396cb8b5c2aa728bcf4f5fb7d76c4dbb12fab03cfee7844e782a964` |
| `src/replay.ts` | `5e84d65224878fc8bd717f120114ede399af3d531fadf9dc8986afaaaad3abf4` |
| `src/store-only/store.ts` | `ce7e57b6e396cb8b5c2aa728bcf4f5fb7d76c4dbb12fab03cfee7844e782a964`（= store.ts） |

`golden.json` 与 `actual.json` 字节相同（37 项全等）；`prepare.mjs` 校验 6 个 `stubs/*.kt` 镜像
与 `manual-extractions.json` 内联 content 一致。

## 映射清单（`arkts-query --android <符号> --json`）

| 符号 | 命中数 | 归类 | 处置 |
|---|---|---|---|
| `java.io.File` | 2 | **mapped**（`symbol/inferred` → `fileIo`；`method/inferred` → `fileIo.writeSync(fd, buffer)`） | 可机械替换 |
| `kotlinx.coroutines.flow.MutableStateFlow` | 0 | **unmapped** | 手写状态容器 |
| `kotlinx.coroutines.flow.StateFlow` | 0 | **unmapped** | 同上 |
| `kotlinx.coroutines.flow.map` | 0 | **unmapped** | 同上 |
| `kotlinx.coroutines.flow.update` | 0 | **unmapped** | 同上 |
| `splitties.init.appCtx` | 0 | **unmapped** | ArkTS 用 AbilityContext 手写 |
| `java.security.MessageDigest` | 0 | **unmapped** | ArkTS 用 `cryptoFramework` 手写 |
| `javax.crypto.Mac` | 0 | **unmapped** | 同上 |
| `cn.hutool.core.codec.Base64` | 0 | **unmapped** | 手写（ArkTS util.Base64Helper） |
| `androidx.room.Entity` | 0 | **unmapped** | 手写（同 #25 的 platformPatterns 缺口） |
| `appDb` / `FileUtils` / `inputStream`（工程内边界） | — | **manual** | 非平台 API，按边界 stub 处理 |

**manual-only：本切片查询集内 0 条**（没有 `none/manual-only` 或 `architecture` 命中）。
即 10 个平台符号里只有 1 个可机械映射、9 个 unmapped —— 这与 `autoLines=2` 直接对应。

## 语义要点（TS 侧必须一致的六处）

1. **无声占位**：`length == 2160` 一律当「没有音频」，`downloadedFile` 返回 null，`saveFrom` 先删后写。
2. **downloadedFile 的五道闸**：`bookUrl` 为 null/空 → null；不是文件 → null；`length <= 0` → null；
   是无声占位 → null。四者顺序不影响结果但都要有。
3. **saveFrom 的分支顺序**：先判占位（删）、再判「已完整」（直接返回、**不覆盖**）、最后才校验源；
   源缺失或空 → null（此时目标已 mkdirs 但没写文件）。
4. **进度分数**：`total <= 0` → 0；否则 `done/total` 走 **Float** 除法（TS 用 `Math.fround` 对齐，标 `// F32:`）。
5. **beginDownload 重置全部字段**：`chapterTotal.coerceAtLeast(1)`（0 → 1），其余字段归零。
6. **删除按 DAO 清单精确到章**：`delete` 返回 `sentenceCount`（= 文件名清单长度，**不是**磁盘上真实删掉的文件数）；
   `deleteChapters` 是逐章求和；`deleteBook` 先删文件再 `deleteForBook`，最后求和。

## 未验证

- **真实音频管线**：合成（`CloudTtsAudioSynthesizer` / `SystemTtsFileSynthesizer`）、解码、播放、
  时间轴、Media3/AudioTrack 全未建模。
- `appCtx.filesDir` 的真实 Android 存储路径与权限；TS 侧用内存 `MemFs`，未验证真实文件系统
  （大小写、并发写、`copyTo` 失败分支）。
- 真实 Room：`@Query`/`@Upsert` 的 SQL、事务、`flowDownloadedChapters` 的响应式刷新；替身是内存表。
- `MD5Utils`/`CryptoUtils`：TS 侧换注入 `Hasher`，未验证与 JCA/hutool 的字节级一致（哈希值不进输出）。
- `System.currentTimeMillis()` 的真实取值；TS 侧注入固定时钟。
- `.ets` 只过 `adapt-arkts`（0 残留、diff needsReview 0），**未跑** lint-arkts / reachability-probe /
  build-hap：本 case 不含 `--harmony-project`，产物未接入工程。
