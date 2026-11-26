# case: progress-manager（S 档切片：图片下载进度管理）

> **证据边界**：golden 由 4 个最小替身驱动 —— `AnalyzeUrl`（只留 `paramPattern`）、
> `ProgressResponseBody`（只留嵌套监听器接口）、`kotlinx.coroutines.flow`（只留
> `subscriptionCount` / `tryEmit` / `asSharedFlow`，外加两个替身专属测试钩子 `drain()` /
> `SubscriptionCounter.increment()`）、`kotlinx.coroutines.channels.BufferOverflow`。
> 它证明的是「TS 转写与**该替身语义**逐项一致」，**不等于**与原 Android 实现（真实 SharedFlow
> 并发/背压语义、Handler 主线程节流、OkHttp 响应体节流）等价。

## 范围

| 项 | 值 |
|---|---|
| 入口 | `app/src/main/java/io/legado/app/help/glide/progress/ProgressManager.kt`（107 行） |
| 闭包 | `minimal`：**5 文件 / 1277 行**（include 3 文件 / 134 行；coupled 边界 2 文件 / 1143 行） |
| 闭包内文件 | `ProgressManager.kt`(107)、`DownloadProgress.kt`(24)、`OnProgressListener.kt`(3) |
| 边界（不进闭包） | `ProgressResponseBody.kt`(70，`android.os.Handler`/`Looper`)、`AnalyzeUrl.kt`(1073，`android.util.Base64`/`media3`/`runBlocking`) |
| 边界 stub | 4 个（`stubs/`，只经 `--manual-extractions` 内联 content 落到 `.src-manual`） |
| 场景 | 11 个 / 32 项（注册即回调、无消费者、缺 Content-Length、百分比取整、clamp 与完成注销、双监听器逐个移除、重复注册去重、仅 Flow 订阅者、事件用原始 url、removeListener 全清、URL key 边界） |
| 转写产物 | `src/store.ts`（`ProgressManagerStore`） |
| 期望数字 | fidelity **100%（32/32 项、11/11 场景）**；adapt 残留 **0**；diff needsReview **0** |

### 入口路径更正

派工单写的是 `app/src/main/java/io/legado/app/model/ProgressManager.kt`，该路径**不存在**。
仓库里 `ProgressManager` 只有一处实现：
`app/src/main/java/io/legado/app/help/glide/progress/ProgressManager.kt`（另有一份
`app/src/test/.../ProgressManagerTest.kt` 测试）。本 case 按真实路径抽取，closureFiles 仍为 5。

## 复现

```bash
node cli/case.ts --case progress-manager --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 180000 --json
# 期望 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

单步（从 `tools/arkts-port` 起跑）：

```bash
node cli/port.ts --src /mnt/d/Project/legado-with-MD3 --stages analyze --json      # exit 0, route=source-translate
node cli/doctor.ts --project ../../harmony --sdk ../../.ohos-sdk/linux --hvigor ../../.ohos-tools/node_modules
node cli/extract-closure.ts --root /mnt/d/Project/legado-with-MD3 \
  --entry app/src/main/java/io/legado/app/help/glide/progress/ProgressManager.kt \
  --out ../../.refs/b2/progress-manager/closure-min \
  --report ../../.refs/b2/progress-manager/closure.json --minimal-closure --json
node cases/progress-manager/prepare.mjs --refs ../../.refs
node cli/gen-golden.ts --lang jvm --src ../../.refs/b2/progress-manager/closure-min \
  --main ../../.refs/b2/progress-manager/closure-min/Main.kt \
  --manual-extractions cases/progress-manager/manual-extractions.json \
  --out ../../.refs/b2/progress-manager/golden --json
node --experimental-strip-types cases/progress-manager/src/replay.ts > ../../.refs/b2/progress-manager/actual.json
node cli/verify-fidelity.ts --golden cases/progress-manager/golden.json \
  --actual ../../.refs/b2/progress-manager/actual.json --json
node cli/adapt-arkts.ts --src cases/progress-manager/src/store-only \
  --out ../../.refs/b2/progress-manager/ets --ets \
  --report ../../.refs/b2/progress-manager/adapt-report.json --fail-on-residual
node cli/diff-gate.ts --before cases/progress-manager/src/store-only --after ../../.refs/b2/progress-manager/ets --json
```

## ROI 实测（切片级判据）

| 量 | 实测 | 来源 |
|---|---|---|
| `autoLines` | **17** | `transcribe-pack --json` → `summary.autoLines` |
| `agentLines` | 87 | 同上 `summary.agentLines` |
| `blockedLines` | 0 | 同上 |
| `manualPointCount` | **3** | 同上 `summary.manualPoints`（2 个 agent-slot + 1 个 input） |
| `harnessLines` | **199** | `wc -l closure-min/Main.kt` |
| `stubCount` | **4** | `manual-extractions.json` 的 `stubs` 条目数（= 边界文件数） |
| `closureFiles` | **5** | `closure.json` → `totals.files` |
| `blockedFiles` | 0 | `summary.blockedFiles` |

```
setupCost = harnessLines + 20 × stubCount + 15 × manualPointCount
          = 199 + 20×4 + 15×3 = 199 + 80 + 45 = 324
autoLines (17) ≥ setupCost (324) ?  →  不成立
closureFiles (5) ≤ 20            ?  →  成立
```

**结论：本切片不通过切片级 ROI（17 ≪ 324），按 decision-rules 应转人写移植，不做自动转写。**
原因是闭包的自动化面极小（17 行，全部是 `ConcurrentHashMap` / `CopyOnWriteArrayList` /
`SharedFlow` 的 import 与调用），而主体 87 行（监听器表、key 规范化、百分比与 clamp、
完成注销）是 `agent` 槽，必须人写。本次仍按派工把管道跑通，产出的是
**harness / golden / fidelity 基线证据**，不是「自动转写收益」的证据。系数 20 / 15 未校准
（首次实跑，decision-rules §5 要求首次实跑后校准，本条登记为未校准）。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `502bdeac7753337a8f9d92d6498a625e76ccf91bace7ee999c2f9e35d34dac8d` |
| `actual.json` | `502bdeac7753337a8f9d92d6498a625e76ccf91bace7ee999c2f9e35d34dac8d` |
| `harness/Main.kt` | `69c2dbac18b7e53b3d89ea086adca0cffd35b1c378813f55b83cf73d875050e2` |
| `manual-extractions.json` | `b7334bb6a118fca0bc4319bdca28ff327c867057f143850f36f1770597a8589d` |
| `prepare.mjs` | `c8862dde075c75182c3caac525913cbfb7e9413fecd47e1f979a9752f33a959f` |
| `case.json` | `56ce828f4eead035a2968220865455951d518011b28a53439be123546542b2d3` |
| `src/store.ts` | `38775252ebb35b128cdc5bdedfc977a9070d88a5ef9e003c0443d428cd5f1cf3` |
| `src/replay.ts` | `2b92b2cd20378be39a8d6ebf20d9aef97b0ea7c1fb3a16e9f4895e3276f05027` |
| `src/store-only/store.ts` | `38775252ebb35b128cdc5bdedfc977a9070d88a5ef9e003c0443d428cd5f1cf3`（= store.ts） |
| `stubs/analyzeUrl.kt` | `85ea22a499d98db627acd53d6df9db25d6c652b64d2c57ccb2e3fd18b7835d3d` |
| `stubs/progressResponseBody.kt` | `7a58b77036e3f6ba43ecb1e79480dae887bce8fc63ab04ec69062f8a0b3d7ea2` |
| `stubs/kotlinxCoroutinesFlow.kt` | `291b765a7488f6e3fe155e3bbe437cdb4a71af09d1213048efe4959ab3737f6d` |
| `stubs/kotlinxCoroutinesChannels.kt` | `21dba57f717248208bbc893f537539e10c2606dca0fdfb4213ccea641e0ff040` |

`golden.json` 与 `actual.json` 字节相同（32 项全等）；`prepare.mjs` 会校验 `stubs/*.kt` 镜像与
`manual-extractions.json` 内联 content 一致，防止两处漂移。

## 映射清单（`arkts-query --android <符号> --json`）

闭包内符号（本切片真正要转写的平台面）：

| 符号 | 命中数 | 归类 | 处置 |
|---|---|---|---|
| `java.util.concurrent.ConcurrentHashMap` | 0 | **unmapped** | ArkTS 用 `Map<string, ...>`，手写 |
| `java.util.concurrent.CopyOnWriteArrayList` | 0 | **unmapped** | ArkTS 用 `Array<T>`，手写 |
| `kotlinx.coroutines.flow.MutableSharedFlow` | 0 | **unmapped** | 手写事件分发，无对应 |
| `kotlinx.coroutines.flow.SharedFlow` | 0 | **unmapped** | 同上 |
| `kotlinx.coroutines.flow.asSharedFlow` | 0 | **unmapped** | 同上 |
| `kotlinx.coroutines.channels.BufferOverflow` | 0 | **unmapped** | 同上 |
| `kotlin.text.Regex` | 0 | **unmapped** | ArkTS 用 `RegExp`，手写 |
| `AnalyzeUrl`（工程内，边界） | — | **manual** | 非平台 API；只取 `paramPattern` 一处语义 |
| `ProgressResponseBody`（工程内，边界） | — | **manual** | 非平台 API；只取嵌套监听器接口 |

边界文件用到的 Android API（不在闭包内，仅登记）：

| 符号 | 命中数 | 归类 |
|---|---|---|
| `android.os.Handler` | 2 | **mapped**（`setTimeout`，`architecture`/`inferred`；跨线程投递语义不同） |
| `android.util.Base64` | 1 | **mapped**（`util.Base64Helper`，`symbol`/`inferred`） |
| `java.io.File` | 2 | **mapped**（`fileIo`，`symbol`/`inferred`） |
| `android.net.Uri` | 1 | **mapped**（`uri.URI`，`architecture`/`inferred` → 人工槽） |
| `android.os.Looper` | 1 | **manual-only**（`mappingKind=none`，`automation=manual-only`） |

**风险**：本切片 7 个平台符号 **0 个有映射**，意味着 ArkTS 侧没有任何机械替换可用，
全部靠手写 —— 这也是 ROI 不通过的直接原因。

## 语义要点（TS 侧必须一致的五处）

1. **key 规范化**：`getUrlNoOption` 只切「逗号后紧跟 `{`」的选项段，且正则用 Java 的
   `\s`（`[ \t\n\x0B\f\r]`，不含 Unicode 空格）；TS 里写死同一字符集，不用 JS 的 `\s`。
   逗号后没有 `{` 的 URL（`p,1.jpg`）不切。
2. **注册即回调**：`addListener` 成功注册后立刻 `invoke(false, 1, 0, 0)`（百分比 1，不是 0）。
3. **事件用原始 url、回调用规范化 key**：`DownloadProgress.url` 保留书源选项段（阅读页按完整
   请求身份匹配），只有监听器表用规范化 key。
4. **百分比是 Float 运算 + 取整 + clamp**：`(bytesRead * 100f / totalBytes).toInt().coerceIn(0,100)`；
   TS 用 `Math.fround` 逐点对齐（标 `// F32:`），负读数 clamp 到 0、超读 clamp 到 100。
5. **完成即注销整条 key**：`isComplete = bytesRead >= totalBytes` 时调 `removeListener(url)`，
   删的是该 key 下**全部**监听器，不是当前这一个。

## 未验证

- 真实 `SharedFlow` 的背压 / `extraBufferCapacity=64` / `DROP_OLDEST` 行为（替身不建模）。
- `ProgressResponseBody` 的主线程节流（`EMIT_INTERVAL_MS=100`）与 OkHttp 响应体读取。
- `.ets` 只过 `adapt-arkts` 结构适配（0 残留、diff needsReview 0），**未跑** lint-arkts /
  reachability-probe / build-hap：本 case 不含 `--harmony-project`，转写产物也未接入工程。
