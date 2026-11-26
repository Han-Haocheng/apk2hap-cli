# case: default-manga-reader-session（S 档半自动切片）

> **证据边界**：golden 由 7 个手写边界 stub 驱动（`kotlinx.coroutines` / `.flow` / `.channels`、
> `splitties.init`、`io.legado.app.R`、两个 gateway 接口），并用 2 条 replacement 把
> `kotlin.uuid.Uuid.random()` 固定成 `"session-fixed"`。它证明「TS 转写与**该替身语义**逐项一致」，
> **不等于**与原 Android 实现等价：真实协程调度、真机 IO、Room/SAF 落库、真实 UUID 都在证据范围外。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/data/repository/manga/DefaultMangaReaderSession.kt`（447 行） |
| 闭包 | `minimal`：**4 文件 / 655 行**（include 2 = 447+154；coupled 2 = 40+14），closureSha256 `9a2028a2e0fab4db7c4bb69d7bc6ebdd966ca2249fcf63d1991aa5cd72ed60c3` |
| 闭包 root | `--root <repo>/app`：用整仓 root 会把 `tools/arkts-port/cases/*/stubs/*.kt` 当工程源码索引进来，闭包涨到 13 文件（工具无 exclude 开关） |
| 边界 stub | 7 个（229 行）+ 2 条 replacement |
| 场景 | 12 个 / 27 项（打开成功/失败、外部选章不写回、章节移动与越界、加载失败与重试、旧 token 丢弃、相邻章提升、预取计数、可见页联动、进度应用、Resume/Pause/Close、单条命令失败不终止循环） |
| 转写产物 | `src/store.ts`（620 行）、`src/replay.ts`（347 行） |
| 期望数字 | fidelity **100%（27/27、12/12、MISSING 0）**；adapt 残留 **0**；diff 漂移全 0；case.ts `pass=true counts={pass:6,warn:0,fail:0,skip:0}` |

## 复现

```
# 0) 闭包（一次性）
cd tools/arkts-port
node cli/extract-closure.ts --root /mnt/d/Project/legado-with-MD3/app \
  --entry src/main/java/io/legado/app/data/repository/manga/DefaultMangaReaderSession.kt \
  --out /mnt/d/Project/legado-with-MD3/.refs/b2/default-manga-reader-session/closure-min \
  --report /mnt/d/Project/legado-with-MD3/.refs/b2/default-manga-reader-session/closure-min.json --json

# 1) 全链路（prepare → golden → replay → fidelity → adapt → diff）
node cli/case.ts --case default-manga-reader-session --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 180000 --json
```

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `5bc01833b3e8a6a3b2668d28a017b4f27b81ab560b11b66bda43172acfab98a9` |
| `actual.json` | `dc0525b863ad2c6f559391441d151ff937bec9d0ba30e3af01b06b3dcd73e205` |
| `src/store.ts` | `85232eb39765367ac0d76a418bac5024847f68eb0bc5fdca5f27c310f34f813a` |
| `src/replay.ts` | `f3ec8c5483da34c2f155b2f217845473ed4466f98e188a7e1176b448f9f95f0b` |
| `harness/Main.kt` | `e0ada18ff9b6fa25fe2add02312e569c4b23854be3a169d3023f47206e01d7b8` |

## 边界 stub / replacement

| 文件 | 行 | 替身语义 |
|---|---|---|
| `stubs/kotlinx_coroutines.kt` | 65 | Job/SupervisorJob/CoroutineScope/launch（**同步执行**）/withContext（直接调用）/delay（立即返回）/ensureActive（空实现） |
| `stubs/kotlinx_coroutines_channels.kt` | 61 | `Channel` + 悬挂式 `ChannelIterator`：命令循环在 send 时被内联唤醒，队列 FIFO |
| `stubs/kotlinx_coroutines_flow.kt` | 38 | Flow/StateFlow/MutableStateFlow/MutableSharedFlow（`emitted` 列表供 harness 读取事件） |
| `stubs/splitties_init.kt` | 5 | `appCtx.getString` 固定串 |
| `stubs/legado_R.kt` | 7 | `R.string.manga_reader_action_failed` 常量 |
| `stubs/gateway_MangaReaderDataGateway.kt` | 39 | coupled 边界接口（人工抽取） |
| `stubs/gateway_MangaReaderSession.kt` | 14 | coupled 边界接口（人工抽取） |
| `replacements` | 2 | 去 `import kotlin.uuid.Uuid`、把 `Uuid.random().toString()` 固定为 `"session-fixed"`（否则 sessionId 随机，golden 不稳定） |

## L3 平台符号映射（`arkts-query --android`）

9 个符号全部 0 命中：本切片没有 android→arkts 等价映射项，全部落«人工迁移类»，无 blocked。

| 符号 | 命中 | 登记类 | 处置 |
|---|---|---|---|
| `kotlinx.coroutines.CoroutineScope` | 0 | manual | Job/Scope 用 ArkTS 任务模型替代（本次以 TS 同步 pump 承载） |
| `kotlinx.coroutines.Job` | 0 | manual | 同上 |
| `kotlinx.coroutines.CoroutineDispatcher` | 0 | manual | ArkTS 主线程/Worker 模型，需人工选定 |
| `kotlinx.coroutines.channels.Channel` | 0 | manual | 命令队列改为 ArkTS 队列 + 显式泵 |
| `kotlinx.coroutines.flow.MutableStateFlow` | 0 | manual | ArkTS 侧用「状态快照 + 回调」或 `@Observed` |
| `kotlinx.coroutines.flow.MutableSharedFlow` | 0 | manual | 事件改为回调列表 |
| `splitties.init.appCtx` | 0 | manual | 用 `UIAbility` context |
| `io.legado.app.R` | 0 | manual | 资源改 `$r('app.string.*')` |
| `kotlin.uuid.Uuid` | 0 | manual | `@ohos.util` 或自建生成器 |

## ROI（切片级，非工程级 13.1%）

| 指标 | 值 |
|---|---|
| autoLines / agentLines / blockedLines | 19 / 549 / 0 |
| agentSlots / manualPoints / rules | 10 / 11 / 3 |
| setupCost（stub 229 + harness 357）÷ 转写 620 行 | ≈ 0.95 —— **系数未校准**，仅作量级参考，不参与门禁 |
| 成本结构 | 命令循环与取消语义全靠手写 stub 撑起（约 1.0 倍转写行数），比 manga-export-writer（纯流/zip）显著更贵 |

## 未验证 / 风险

1. stub 的 `launch` 是**同步执行**、`delay` 立即返回、`ensureActive` 空实现：取消语义只靠 `Job.isActive` 与
   `token/revision` 守卫表达，真实调度下的抢占、重入与取消时序未覆盖。
2. 虚拟时钟让 `scheduleProgressPersist` 恒走「已到期」分支（真实实现可能走 `delay` 分支）；两条分支的可观测日志一致，
   但节流行为（3s 窗口内合并）未被验证。
3. gateway 为假实现：Room/文件/SAF、真实 chapters 页数、真机恢复进度均未验证；golden 只覆盖状态机与调用序列。
4. 闭包必须有 `--root <repo>/app`：整仓 root 会把工具自身的 case stub 当源码捞进闭包（13 文件），这是工具缺少 exclude 的已知问题。
