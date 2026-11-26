# case: translation-cache-repository（S 档切片：译文缓存仓库）

> **证据边界**：入口 193 行的核心是真**文件系统**行为——缓存命名、写读、分块 jsonl 追加/过滤/排序、按语言删除、体积统计。
> golden 在 JVM 上跑**真实 `java.io.File`**（临时目录），因此这几类语义是实测出来的；
> 但三处被替身替换：`Book.getFolderName()`/`BookChapter.getFileName()`（复刻上游同名方法，含 MD5 与文件名清洗）、`BookHelp.cachePath`（只给缓存根目录）、`com.google.gson`（只支持 TranslationCache 的单行 JSON）。
> TS 侧把 `java.io.File` 换成 `FileSystem` 抽象 + 内存实现（ArkTS 侧对应 `@ohos.file.fs`），`gson` 换成同格式编解码——**因此 golden 证明的是「路径/过滤/排序/删除/JSON 往返逻辑与替身语义一致」**，不等于真实 gson 反射序列化行为。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/data/repository/TranslationCacheRepositoryImpl.kt`（193 行） |
| 闭包 | `minimal`：extract-closure 报 **20 文件**（include 16 / coupled 4），其中 **11 条是 `tools/arkts-port/cases/*/stubs/*`**（历史 case 的 gson/coroutines/Keep 桩被全工程扫描索引进来），**3b 已全部删除** → 实留 **9 文件**（include 5：Impl 193 / Gateway 70 / TranslationCache 29 / CryptoUtils 55 / MD5Utils 26；coupled 4：Book / BookChapter / BookHelp / UriExtensions），与派单 `closureFiles=9` 一致 |
| 边界 stub | **7 个**（androidx.annotation.Keep / com.google.gson / kotlinx.coroutines / Book / BookChapter / BookHelp / **cn.hutool.core.codec.Base64**），只经 `--manual-extractions` 内联 content 落进 `.src-manual` |
| 场景 | 10 个（缓存命名、写读往返+空内容、未写入返回 null、分块落盘与 hash/成功态过滤+排序、单块读取、md5 与 cacheKey、缓存体积不含 chunk、单章删除、按书按语言删除、清全部 chunk） |
| 转写产物 | `src/translationCacheRepository.ts`（589 行，含 MD5 与内存 FS）+ `src/replay.ts`（126 行） |
| 期望数字 | fidelity **100%（10/10 项、10/10 场景）**；adapt 残留 **0**；case.ts `pass=true counts={pass:5,warn:0,fail:0,skip:0}` |

## 复现

```bash
node cli/case.ts --case translation-cache-repository --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 300000 --json
# 实测 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

前置：`extract-closure --root <legado> --entry app/src/main/java/io/legado/app/data/repository/TranslationCacheRepositoryImpl.kt --out ${refs}/b2/translation-cache-repository/closure-min --minimal-closure`，随后按 3b 删除 `tools/` 路径。

## ROI 实测（decision-rules §3，工具=transcribe-pack summary）

| 项 | 值 | 来源 |
|---|---|---|
| closureFiles | **9**（3b 后；extract-closure 原始 `totals.files=20`） | extract-closure report |
| autoLines | **3** | transcribe-pack `summary.autoLines`（agentLines 328、auto 2 / agent 11 槽、blockedFiles 0、androidApis 9） |
| harnessLines | **189** | `harness/Main.kt` 实测行数（pack 按 basename 排除） |
| stubCount | **7** | `manual-extractions.stubs` |
| manualPointCount | **15** | transcribe-pack `summary.manualPoints` |
| setupCost | 189 + 20×7 + 15×15 = **554** | harnessLines + 20×stub + 15×manualPoint |
| 准入判定 | **未通过**：3 ≥ 554 为假 | `autoLines ≥ setupCost`；`closureFiles ≤ 20` 满足 |
| 硬限制 | 不触发 | blockedFiles 0；无 JNI/动态反射；UI 0% |

**口径说明（供裁决，不自改判据）**：本切片 `autoLines=3` 已经是四条 S 档里最高的（前三条为 0 / 74 / 0），但 autoLines 只统计**命中 Android 等价映射的 import/调用行**（`java.io.File→fileIo`、`java.io.InputStream→fileIo.readSync` 等 9 条 androidApis），
而闭包主体是文件命名/过滤/排序/JSON 往返这些**无映射可机械套用**的逻辑，故必然落在 agent 槽。该系数组合（20/15）在此仍判不过，**系数未校准**（decision-rules §5）。判据与 golden 未改动。

## 映射清单（transcribe-pack androidApis 9 条 + arkts-query 复核）

| 符号 | 用途 | 映射结果 | 类别 |
|---|---|---|---|
| `java.io.File` | 缓存文件/目录（Impl + Gateway 各一处） | `fileIo`（symbol/inferred） | **mapped** |
| `java.io.InputStream` | MD5Utils / CryptoUtils 流式摘要 | `fileIo.readSync(fd, buffer)`（method/inferred） | **mapped** |
| `com.google.gson.Gson` | chunk jsonl 编解码 | `JSON`（architecture/measured） | manual-only |
| `androidx.annotation.Keep` | TranslationCache 注解 | — / none/manual-only | manual-only |
| `java.security.MessageDigest` | MD5 摘要 | arkts-query n=0 | unmapped |
| `javax.crypto.Mac` / `javax.crypto.spec.SecretKeySpec` | HMAC（本切片未调用，闭包内存在） | arkts-query n=0 | unmapped |
| `cn.hutool.core.codec.Base64` | CryptoUtils 宽容 base64 解码 | arkts-query n=0 | unmapped（本切片仅需编译，打桩） |

- **mapped**：2 类 3 处（File×2、InputStream×1）。
- **manual-only**：2 条（Gson、Keep）。
- **unmapped**：4 条（MessageDigest、Mac、SecretKeySpec、hutool Base64）。

## 平台模式缺口（#25，已提上游）

`TranslationCache.kt` 带 `@androidx.annotation.Keep`，而 jvm `platformPatterns` 未覆盖 `androidx.annotation.*`，导致它被当成普通 include 文件拖进闭包、必须额外打一个 `Keep` 注解桩才能编译。
本次按 3b 口径处理：**不动上游源码、不删真实文件**，只补 `stubs/annotation/Keep.kt` 并在 `boundarySymbols` 里登记；缺口本身记在此行，供上游补 platformPatterns。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `cd9618434f40fb09536bb6c81cbc8c10f3f7afe0c1c1174514b273b476493218` |
| `actual.json` | `f933d2f32e5e67d871bc03205833e6ec51bad4327253b9edf9e635414a1cc092` |
| `harness/Main.kt` | `49a4e7233cda95a1f93a060c2081ba23811846e20bcf19080706690933651f55` |
| `manual-extractions.json` | `dfc10d23bb3090499ca055d1c13cfea45ad6c74b8b6491b4bf599c23bf9e7036` |
| `src/translationCacheRepository.ts` | `19c12c8740407bb2a023b299d769fdb76344fe90d165134e8652654c3fd3bbb7` |
| `src/replay.ts` | `83b4bb3e8c416f98fcf55bc3dc9aac1b9f184136c114a41b8dcc130a4f414f03` |
| `stubs/**`（7 文件聚合） | `b51f482c4492881be74043f36a1028911cde1702a32b55fe2194c15bb1c978` |

## 语义要点（TS 侧必须与原实现一致）

1. 缓存文件名 = `{chapter.getFileName() 去掉 .nb}.{lang}.nb`；章节名本身是 `%05d-{md5_16(title)}.nb`，书目录名 = `书名清洗后截前 9 字 + md5_16(bookUrl)`（s1 同时钉住两段）。
2. `readTranslation` 把**空文件视为未缓存**（`content.ifEmpty { null }`，s2 先写 hello 再写空串）。
3. `getCachedChunks` 必须同时满足「`originalContentHash` 相等」与「`isSuccess`（status==2）」并按 `chunkIndex` 升序（s4：同 hash 的 PENDING 块被过滤掉）。
4. `getTranslationCacheSize` 只累加 `.nb` 且文件名含 `.` 的文件，`*.chunks.jsonl` 不计（s7：`size=14` 而 `chunkFilesExcluded=1`）。
5. `deleteTranslation` 同时删缓存文件与其 chunk 文件；`deleteTranslationForBook` 只删目标语言的 `.nb` 与 `.{lang}.chunks.jsonl`，其它语言保留（s8/s9）。

## 未验证风险

- `java.io.File` 的真实 IO 语义（权限、mkdirs 返回、删除只读文件、`listFiles()` 为 null）在 TS 侧由内存 FS 近似；ArkTS 换 `@ohos.file.fs` 后需重跑同一组场景。
- `gson` 替身只支持 TranslationCache 扁平对象，且 TS 侧重写了同格式编解码；真实 gson 的字段命名策略/类型宽容度未覆盖。
- `MD5` 在 TS 侧是自实现（RFC1321），已由 s6 与文件名场景逐字节对齐 golden；但性能与大输入（> 数 MB）未验证。
- `CryptoUtils` 的 HMAC/hutool Base64 分支在本切片只参与编译，未被场景覆盖。
