# case: coroutine（S 档切片 b1）

> **证据边界**：golden 由三个边界替身驱动 —— `kotlinx.coroutines` 的确定性替身（单线程 FIFO 事件循环 +
> 显式挂起）、`kotlinx.coroutines.sync.Semaphore` 替身、`io.legado.app.utils.printOnDebug` 空实现。
> 因此本 case 证明的是「TS 转写与**该替身语义**逐行一致」，**不等于**与真实 kotlinx-coroutines
> 运行时（多线程调度、真实时钟、结构化并发）等价。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/help/coroutine/Coroutine.kt`（254 行）+ `ActivelyCancelException.kt`（12 行）+ 边界 `app/src/main/java/io/legado/app/utils/LogUtils.kt`（148 行，coupled） |
| 闭包 | `minimal`：**3 文件 / 414 行**（2 个 include 266 行 + 1 个 coupled 边界 148 行） |
| 边界 stub | 3 个：`kotlinx.coroutines`、`kotlinx.coroutines.sync.Semaphore`、`io.legado.app.utils.printOnDebug` |
| 场景 | 12 个（正常链 / 异常链 / onErrorReturn 值与 null / timeout 命中与未命中 / 信号量串行 / 父作用域级联取消 / 主动取消 / LAZY 启动状态 / 未启动即取消 / 回调 context 分支） |
| 转写产物 | `src/coroutine.ts`（主体）、`src/replay.ts`（重放） |
| 期望数字 | fidelity **100%（18/18 项、12/12 场景）**；adapt 残留 **0**；diff-gate needsReview **0** |

## 复现

```bash
node cli/case.ts --case coroutine --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 120000 --json
# 期望 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `33a212a8a6c970c3e0f9c3ada4a619a950b73c5a48d4c1e71437c9615b9bcc38` |
| `src/coroutine.ts` | `fd57cb2470aed2df2368d08d3367c79491e94afa14f2e52b55e1feafa0165043` |
| `src/replay.ts` | `9f0326456d4cfff278f59ecad21a472f6b692da2d0b1c36dd26cccaa1e015059` |
| `harness/Main.kt` | `cf51b91c80923a4cf3a0d402ccd4100ff5fa0e3d211d5840290471882a854022` |
| `stubs/kotlinx_coroutines.kt` | `a16007dc3c1245d7a11437a1089562ac48b9b41b4e80f35beb7cb2df450a43cc` |
| `stubs/kotlinx_coroutines_sync.kt` | `8b3e5f25ac008c38e8b39526fca8cca8cc4536da7a30f8de0b4cdcd1e24e9144` |
| `stubs/logutils_print_on_debug.kt` | `1fd0dd8edf0eff0cf53413377c50f4d2233a1aa5a527d12f7df55ce36dbfab0b` |
| `actual.json`（重放产物，落 `out/`） | `8673d5321a77e18e527c2c9b50b22107a05ae2043a559e234946792b4cf8f1aa` |

## 判栈与环境（步 1/2）

| 项 | 实测 |
|---|---|
| `port --stages analyze` | exit 0；`stackGate.pass=true`、`route=source-translate`、`kind=source-tree`、`confidence=high` |
| blockers | `["modules:rhino","baselineprofile"]`（scope 已排除的模块，不在本切片） |
| 仓库级 verdict | `low`（autoConvertible **13.1%** / 406535 行 < 15% 门线）→ 不据此扩大自动转写范围；本切片是人工指定的 S 档入口 |
| `doctor` | PASS 12 / WARN 0（SDK 26.0.0、hvigor、jvm 27、kotlinc 2.4.21） |

## 3b 去污染（闭包里的 tools/）

minimal 闭包把工具自身的 case stub 当成 `kotlinx.coroutines` 的 package 提供方复制了进来：
`tools/arkts-port/cases/{ai-task-manager,latest-chapter-scheduler,manga-export-writer,regex-cast-store}/stubs/kotlinx_coroutines.kt`（4 文件 / 352 行）。
按 3b 口径删除闭包内 `tools/`，`prepare.mjs` 每次重跑都再清一次（防重复声明）。
清理后编译集 = `Coroutine.kt`(254) + `ActivelyCancelException.kt`(12) =**2 个 include / 266 行**，
加 coupled 边界 `LogUtils.kt`(148) 合计**3 文件 / 414 行**。
`closure-min.json` 的 `files/totals` 仍是清理前的 7 文件 / 766 行（工具报告不做二次编辑），
真实编译集以闭包目录为准。

## 映射清单（L3：`arkts-query --android <符号> --json`）

| 闭包内符号 | 命中 | 分类 | 处置 |
|---|---|---|---|
| `kotlinx.coroutines.Dispatchers` | 0 | **unmapped** | 平台边界替换：替身用 Loop 的上下文标记，ArkTS 侧按真实运行时重写 |
| `kotlinx.coroutines.Job` / `launch` / `CoroutineScope` | 0 | **unmapped** | 同上（调度与结构化并发） |
| `kotlinx.coroutines.withContext` / `withTimeout` | 0 | **unmapped** | 同上（挂起点语义） |
| `kotlinx.coroutines.CoroutineStart` / `CancellationException` | 0 | **unmapped** | 同上（启动模式与取消类型） |
| `kotlinx.coroutines.sync.Semaphore` | 0 | **unmapped** | 同上（许可模型） |
| `kotlin.coroutines.CoroutineContext` | 0 | **unmapped** | 同上 |
| `io.legado.app.utils.printOnDebug` | 0 | **unmapped** | 日志平台边界：替身空实现 |

边界文件 `LogUtils.kt` 的平台 import（不在闭包内，是 `printOnDebug` 的真实实现依赖）：

| 平台符号 | arkts-query 命中 | 分类 | 处置 |
|---|---|---|---|
| `android.util.Log` | `hilog` / symbol / **measured** | mapped | 日志 → hilog（domain 与 tag 需按规范分配） |
| `android.content.Context` | `common.UIAbilityContext` / architecture / **inferred** | mapped | 边界实现依赖 |
| `android.os.Build` | `deviceInfo` / symbol / **measured** | mapped | 版本/机型分支 |
| `android.webkit.WebSettings` | `Web` / architecture / **inferred** | mapped | UA 相关分支 |

**manual-only：本切片 0 条**（闭包内没有工具标 manual-only 的符号）。
结论：本切片的逻辑主体是**协程运行时语义**，arkts-query 对 `kotlinx.coroutines` 0 覆盖，
属于**平台边界替换，不是逐行等价**；fidelity 100% 只覆盖「TS ↔ 替身」这一层。
不自行发明 ArkTS 等价物（`hilog` 等映射以 `rules/api-mapping.md` 生成的 JSON 为准）。

## 语义要点（TS 侧必须一致的四处）

1. `dispatchVoidCallback` **没有** `isActive` 守卫，`dispatchCallback` **有**：
   所以取消后 `onFinally` 仍会执行（s8/s9 的 trace 以 `finally` 收尾），而 `onSuccess/onError` 不执行。
2. `onErrorReturn(null)` 不算「已消费」（`errorReturn?.value?.let{...} ?: false` 中 null 不进 let）：
   成功回调不执行、错误回调照常执行（s4）。
3. `onCancel` 注册的 `invokeOnCompletion` 只处理「`CancellationException` 且非 `ActivelyCancelException`」：
   父作用域级联取消走这条（s8 `cause=cancelled`），显式 `cancel()` 走方法内的直派分支（s9 `cause=actively`）。
4. 替身的确定性约定：`launch` 只入队、`drain()` 才推进；`advanceTimeBy` 用虚拟时钟，
   越过 `withTimeout` 截止点后从挂起点抛 `TimeoutCancellationException`（s5）；
   `Semaphore.release` 有等待者时入队唤醒而不自增许可（s7）。

## 未覆盖与未验证

- 真实多线程调度、真实时钟、`Job.join` / `Deferred`、异常向父作用域传播（上游 `catch` 吞掉异常，替身照此）。
- L6b（lint-arkts / reachability-probe / build-hap）**未跑**：本切片只到 adapt + diff 结构门。
- ArkTS 运行期对 Generator 的支持未验证：`adapt-arkts` 结构层 0 残留不等于 `.ets` 可运行。
