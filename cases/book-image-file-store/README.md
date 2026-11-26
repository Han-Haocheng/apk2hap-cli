# case: book-image-file-store（S 档半自动切片）

> **证据边界**：golden 由真实 JVM 临时目录驱动，边界 stub 只替身 `kotlinx.coroutines.sync` 的
> `Mutex`/`withLock`；TS 侧用**内存文件系统**实现同一组注入端口（`FileSystem`/`ByteSource`）。
> 因此本 case 证明「TS 转写与**注入端口语义下的 Kotlin 实现**逐项一致」，
> **不等于**与原 Android 实现（真实外部存储、`fd.sync` 落盘、真并发、协程取消）等价。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/help/book/BookImageFileStore.kt`（223 行，entry）+ 同包 coupled `BookExtensions.kt`（748 行，**无被引用符号**） |
| 闭包 | `minimal`：**2 文件 / 971 行**（include 223 + coupled 748），closureSha256 `3867e53899a644edf56b658a9af7367e286f373e11ec2f4d400cf5b7bf02876e` |
| 边界 stub | 1 个：`kotlinx.coroutines.sync`（`Mutex` + `withLock`，内联 content 经 `--manual-extractions` 注入） |
| 场景 | **16 个 / 36 项**（租约、在线标记、显式下载索引、预算淘汰、子树保护、迁移保护、文件锁、有效性、原子写入、取消与非法参数） |
| 转写产物 | `src/store.ts`（转写主体）、`src/replay.ts`（重放） |
| 适配输入 | `src/store-only/store.ts`（只喂转写主体，harness/replay 不进 `--fail-on-residual`） |
| 期望数字 | fidelity **100%（36/36 项、16/16 场景、MISSING 0）**；adapt 残留 **0**；diff-gate `needsReview=0`；case.ts `pass=true counts={pass:5,warn:0,fail:0,skip:0}` |

栈判定与环境的实测证据（步骤 1–2）：

| 门禁 | 实测 |
|---|---|
| `port --stages analyze` | exit 0，`route=source-translate`，`confidence=high`，`stackGate.pass=true` |
| `out/logs/stack-gate.json` blockers | `modules:rhino`、`baselineprofile` —— 均为闭包之外的模块级阻塞，不在 `app/.../help/book` 切片内，未处置进本 case |
| repo 级 analyze | `verdict=low`（13.1% 可自动转写）；本切片是人工指定的最小闭包（2 文件），不据此改判，也不外推到整仓 |
| `doctor` | PASS 12 / WARN 0 / FAIL 0 |
| 3b 去污染 | 闭包内**未出现** `tools/` 路径（无需删除）；`prepare.mjs` 保留 `rm -rf <closure>/tools` 与 `rm -rf <closure>/stubs` 作为护栏（预置 stub 进闭包会让 gen-golden `exit 2`） |

## 映射清单（L3，`node cli/arkts-query.ts --android <符号> --json` 实测）

| 平台符号 | 结果 | 等价物 | automation | 本切片的处置 |
|---|---|---|---|---|
| `java.io.File` | mapped | `fileIo` | inferred | 路径改 `string`，文件操作走注入端口 `FileSystem` |
| `java.io.FileOutputStream` | mapped | `fileIo.writeSync(fd, buffer)` | inferred | 注入端口 `FileSystem.writeBytes` + `sync` |
| `java.io.InputStream` | mapped | `fileIo.readSync(fd, buffer)` | inferred | 注入端口 `ByteSource.read(target, offset, length)` |
| `java.io.File.lastModified` | unmapped | — | — | 由调用方注入 `readAccessTime` 回填 |
| `java.io.File.createTempFile` | unmapped | — | — | 端口方法 `FileSystem.createTempFile` |
| `java.nio.file.Files` | unmapped | — | — | 端口方法 `FileSystem.rename/moveAtomic` |
| `java.nio.file.Files.move`（ATOMIC_MOVE/REPLACE_EXISTING） | unmapped | — | — | 端口方法 `FileSystem.moveAtomic` |
| `java.nio.file.Path` | unmapped | — | — | 不进入 TS 面（纯 `string` 路径） |
| `java.io.IOException` | unmapped | — | — | 端口契约：失败即抛 `Error`（消息与上游一致） |
| `java.io.Closeable` | unmapped | — | — | 返回 `FileLease`（幂等 `close()`） |
| `java.util.Properties` / `.load` / `.store` | unmapped | — | — | `parseProperties`/`formatProperties` + 端口读写 |
| `java.util.concurrent.atomic.AtomicBoolean` | unmapped | — | — | 单线程下用 `boolean` 守卫，语义等价仅限串行调用 |
| `kotlinx.coroutines.sync.Mutex` | unmapped | — | — | boundary stub（声明互斥），TS 侧同步执行 `block` |
| `kotlinx.coroutines.sync.withLock` | unmapped | — | — | 同上；`withFileLock` 只保留租约生命周期语义 |

汇总：**mapped 3（全部 `inferred`）/ manual-only 0 / unmapped 11**。

> `unmapped` 与 `manual-only` 在这里都是**平台边界替换，不是逐行等价**：工具没有给出 ArkTS 等价物，
> 本 case 的做法是把它们收敛成窄接口（`FileSystem`/`ByteSource`/`FileLease`）由宿主实现，
> TS 主体只保留编排与协议。宿主实现（真实 `fileIo`、原子替换能力、取消传播）未在本 case 验证。
> 未自行发明任何等价 API。

## 复现

```bash
node cli/case.ts --case book-image-file-store --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 120000 --json
# 期望 pass=true counts={pass:5,warn:0,fail:0,skip:0}

# 分步（与 case.json 的 argv 一致）
node cases/book-image-file-store/prepare.mjs --refs /mnt/d/Project/legado-with-MD3/.refs
node cli/gen-golden.ts --lang jvm \
  --src /mnt/d/Project/legado-with-MD3/.refs/b1/book-image-file-store/closure-min \
  --main /mnt/d/Project/legado-with-MD3/.refs/b1/book-image-file-store/closure-min/Main.kt \
  --manual-extractions cases/book-image-file-store/manual-extractions.json \
  --out out/case/book-image-file-store/golden --json
node --experimental-strip-types cases/book-image-file-store/src/replay.ts \
  > out/case/book-image-file-store/actual.json
node cli/verify-fidelity.ts --golden cases/book-image-file-store/golden.json \
  --actual out/case/book-image-file-store/actual.json --json
node cli/adapt-arkts.ts --src cases/book-image-file-store/src/store-only \
  --out out/case/book-image-file-store/ets --ets \
  --report out/case/book-image-file-store/adapt-report.json --fail-on-residual
```

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `48f3a1afff160542967e5737bda11cb12e82cbae418c0906a79bcf6c6de2ae8a` |
| `actual.json` | `48f3a1afff160542967e5737bda11cb12e82cbae418c0906a79bcf6c6de2ae8a`（与 golden 逐字节相同） |
| `harness/Main.kt` | `974ffff862bd49d70d050422d44df16ff9b5f0ea76ca3fc4fd6ca9bc49163a1f` |
| `stubs/kotlinx_coroutines_sync.kt` | `9c3c4efad1917ae67c6435528107b49ae09df6ad879e1b0ec60be41fb710e9de` |
| `manual-extractions.json` | `bbe321a8edbdc10f022e3bce7d599468caac41c3da45902ef8e63852cbbd4aa6` |
| `src/store.ts` = `src/store-only/store.ts` | `46be3fccf0437b39ce01fd5973c19dab9e1e70fc83fa446bdf34340d90325a8e` |
| `src/replay.ts` | `01bf0ec79472952f25f1e1918a463b6cb12eab6b8e90eb215351c24f8a7554cc` |

`prepare.mjs` 会校验 `stubs/kotlinx_coroutines_sync.kt` 与 `manual-extractions.json` 的内联 `content`
逐字节一致（stub 单一真源），不一致直接 `exit 1`。

## 场景表（16 场景 / 36 项）

| 场景 | 断言 |
|---|---|
| `s1_pin_lease` | pin 登记租约 → `deleteIfIdle` 拒绝删除；close 后可删；重复 close 幂等 |
| `s2_online_cycle` | 在线标记建立 / 重复建立 / touch / 关闭 / 重复关闭；marker 与 `isOnline` 同步 |
| `s3_explicit_blocks_online` | 显式下载文件 `setOnline(true)` 提前返回；`chapter.<key>` 精确匹配 |
| `s4_retain_clears_online` | `retainDownload` 清在线标记；多次保留累积章节键 |
| `s5_index_schema` | index 的 `version=1` 才采信章节键（缺失 / `version=2` 均 false） |
| `s6_trim_evicts_oldest` | 预算 25 → 按 accessTime 淘汰最旧 (a)，b/c 保留，marker 同步删除 |
| `s7_trim_skips_explicit_and_leased` | 显式下载不进候选；带租约文件删不掉；其余照常淘汰 |
| `s8_delete_if_idle_children` | 子路径租约阻止父目录清理；先关子、再关父，最后整目录可删 |
| `s9_move_if_idle` | 源/目标任一有租约则整次不迁移；无租约时 rename 成功且内容保留 |
| `s10_with_file_lock` | 锁内条目在册（清理被拒），退出后条目回收（清理放行），文件未被真删 |
| `s11_is_valid` | 空文件 / 校验器拒绝 / 文件缺失 均为 false |
| `s12_write_replaces` | 临时文件 + 同目录原子替换；内容/长度正确，目录只剩目标文件 |
| `s13_write_invalid_keeps_old` | 校验失败抛「图片数据无效」，旧文件保持，临时文件不残留 |
| `s14_write_ensure_active` | `ensureActive` 第 2 次抛错即中止（`calls=2`），旧文件保持，临时文件不残留 |
| `s15_write_creates_parents` | 目标父目录缺失时由写入路径创建 |
| `s16_trim_negative_budget` | 负预算触发 `require`，消息 `Failed requirement.` |

## 语义要点（TS 侧必须一致的四处）

1. `pin` 与 `withFileLock` **共用** `entries` 登记；`deleteIfIdle` 用 `absolutePath` 精确匹配 + `path + "/"`
   前缀匹配，所以子树里的租约能阻止父目录清理（s8），而迁移要同时保护源和目标（s9）。
2. `setOnline(true)` 对**显式下载文件提前返回**（s3）；`retainDownload` 末尾必定 `setOnline(false)`，
   所以保留章节会清掉在线标记（s4）。
3. `trimOnlineCache` 的候选只来自 `.online` 目录下的 marker；达到/低于预算且文件仍在时 `continue`，
   带租约文件删不掉时**不扣减总额**（s6/s7）；删除前还要复核 marker 与显式下载状态。
4. 写入协议：`临时文件 → ensureActive → validate(temp) → moveAtomic(REPLACE_EXISTING)`；
   `ensureActive` 抛错或校验失败都保留旧文件，且 `finally` 删除临时文件（s13/s14）。

## 未验证 / 证据边界

- 真实 Android 外部存储（SAF/FUSE）、`fd.sync()` 的真实落盘、跨进程可见性未验证。
- 真并发（两线程同时 `pin`/`deleteIfIdle`）、协程挂起与取消语义未覆盖；stub `Mutex` 是同线程可重入锁。
- `BookExtensions.kt`（coupled，748 行）没有被引用符号，未编译进 golden；其平台 import
  （`android.net.Uri`、`androidx.core.net.toUri`）不受本 case 证据覆盖。
- `java.util.Properties` 只投影了 `key=value` 与注释跳过；Java 的转义/续行规则未覆盖，
  但 case 内的 index 内容全部是 ASCII `key=value`。
- adapt 无变换（`diff-gate` 的 `files=[]`），说明 `store.ts` 的 TS 结构本身已是 `.ets` 可接受的形态；
  这不等于它在鸿蒙工程里能编译（L5c 未执行，本切片不跑 hvigor）。
