# case: manga-export-writer（S 档半自动切片）

> **证据边界**：golden 由 `kotlinx.coroutines` 的最小替身（`CancellationHook` + 空 `currentCoroutineContext()` + 开关式 `ensureActive()`）驱动。
> 它证明「TS 转写与**该替身语义**逐项一致」，**不等于**与原 Android 实现（真实协程取消、真实
> `ZipOutputStream`、真实 `File`/SAF 目标）等价。夹具里的输入/输出流是内存实现，落盘、URI、
> 并发写入都不在证据范围内。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/data/repository/manga/MangaExportWriter.kt`（142 行） |
| 闭包 | `minimal`：**1 文件 / 142 行**，closureSha256 `ff19ad8a47b11dd796a3f76e61258c7e0ad09a767e5451c0c08c44a3156c43e5` |
| 边界 stub | 1 个：`kotlinx.coroutines`（CancellationHook / currentCoroutineContext / ensureActive） |
| 场景 | 12 个 / 33 项（命名与补零、空列表、safeName 边界、uniqueName 大小写、folder 字节搬运、cbz 条目、格式不支持、导出中途换格式、零进度流、取消传播） |
| 转写产物 | `src/store.ts`（转写主体）、`src/replay.ts`（重放） |
| 适配输入 | `src/store-only/store.ts`（只喂转写主体，harness/replay 不进 `--fail-on-residual`） |
| 期望数字 | fidelity **100%（33/33 项、12/12 场景、MISSING 0）**；adapt 残留 **0**；case.ts `pass=true counts={pass:5,warn:0,fail:0,skip:0}` |

## 复现

```
# 0) 闭包（一次性；prepare 只负责把 harness 放进闭包，不产闭包）
cd tools/arkts-port
node cli/extract-closure.ts --root /mnt/d/Project/legado-with-MD3 \
  --entry app/src/main/java/io/legado/app/data/repository/manga/MangaExportWriter.kt \
  --out /mnt/d/Project/legado-with-MD3/.refs/b1/manga-export-writer/closure-min \
  --report /mnt/d/Project/legado-with-MD3/.refs/b1/manga-export-writer/closure-min.json \
  --minimal-closure --json

# 1) 全链路复跑
node cli/case.ts --case manga-export-writer --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 120000 --json
```

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `3f4bada30dac506640b0d7d9b481089b6d9bd5db11a5be39c0a68ecabf438af9` |
| `src/store.ts` | `1f5e36d890e06bceb5d4ab66ca9f41de14f81fc6b457ed2d1999baf700f529d6` |
| `src/replay.ts` | `6ed717d05e853ef9409bb9fd3c2fe6a2547bd149fd093892cce010eacfc50f83` |
| `harness/Main.kt` | `2fdd410dc75c50c047199b9665a1e5fa65426e96f548aeaab1b30e98b7bdbfe1` |
| `actual.json` | `5b54d72781e8d766dab725fa6d1282c00eca2c8ee166a94ceeed5d4c79fb286c` |

## 语义要点（TS 侧必须一致）

1. `imageExtension` 先读满 64 字节再判定（EOF 提前结束也算），`read` 返回 0 直接抛
   `Image stream made no progress`；判定顺序 jpg → png → gif → webp(RIFF+WEBP@8) → bmp → avif，
   avif 除 `ftyp@4` 还要 `avif/avis@8` 或从偏移 16 起按 4 字节步进命中。
2. `copyPage` 是 `mark(64) → 嗅探 → 与 prepare 记录的扩展名比对 → reset → 搬运`；不一致时抛
   `Image format changed during export`，且**此时一个字节都还没写出**（s9 `written=0`）。
3. 取消不被包装：`catch` 里重新 `ensureActive()`，取消异常原样抛出（s11 直接取消、s12 在 try 内取消）；
   只有非取消异常才转成 `MangaExportPageException`。
4. `writeCbz` 的 `setLevel(NO_COMPRESSION)` 在 JDK 实测下本地文件头 method 字段仍是 **8（DEFLATED）**
   （level=0 的 deflate 输出 stored 块）。TS 侧 harness 按实测镜像该字段，只断言条目数 / 名字 / method，
   **不把 zip 字节长度写进 golden**（ZipEntry 时间戳不稳定）。

## 技能层产物（L0/L1/L2 证据）

| 步骤 | 命令 | 结果 |
|---|---|---|
| L0 栈判定 | `port --src <repo> --stages analyze` | exit 0，`route=source-translate`、`kind=source-tree`，日志 `out/logs/stack-gate.json` |
| L1a 分诊 | 同上（analyze 阶段） | PASS |
| L1b 上下文 | `pack-context --closure closure-min` | 2 文件 / 463 行 / 470 est tokens → `context.md` |
| L2b 任务包 | `transcribe-pack --closure closure-min --golden golden.json` | agentSlots 5（agent 4 / blocked 0 / auto 0），harness 已排除 |
| L2a golden | `gen-golden --lang jvm` | exit 0，`stable=true`、`runs=2` |
| L6a 保真 | `verify-fidelity` | 100%（33/33、12/12、missing 0） |
| L2d 适配 | `adapt-arkts --ets --fail-on-residual` | exit 0，扫描 1 文件，残留 0 |

产物路径（本次运行的工作目录，未入库）：`.refs/b1/manga-export-writer/{golden,context.md,transcription,out,ets}`。

## 未验证 / 风险

1. stub 的 `ensureActive()` 是**开关式**近似：真实实现读 `CoroutineContext` 里 Job 的状态，
   取消时机由调度器决定；本 case 只能证明「取消分支不被包装」这条控制流，不证明真实取消时序。
2. 输入/输出是内存流：真实上游用 `InputStream`（网络/缓存文件）与 `OutputStream`（SAF/Files），
   分块读写的 block 边界、短读、`BufferedOutputStream` 行为未覆盖；`mark(64)+reset` 在真实
   `BufferedInputStream` 上依赖 8192 缓冲，样本数据均小于该缓冲。
3. zip 只断言结构（条目数/名字/method），压缩结果字节未比对；时间戳不稳定，故不纳入 golden。
