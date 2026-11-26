# case: http-tts-synthesis-limiter（S 档半自动切片）

> **证据边界**：golden 由真实 JVM 单线程驱动，`kotlinx.coroutines.flow` 用本目录的最小替身
> （`MutableStateFlow.value` + `first{}` + 手动泵 `FlowScheduler`）；取消用 `FlowScheduler.cancelPending()`
> 显式模拟。因此本 case 证明「TS 转写与**该替身语义**逐项一致」，**不等于**与真实 kotlinx
> `StateFlow` 并发唤醒/协程取消等价（真实实现无公平性、有并发、有 confalte）。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/help/readaloud/playback/HttpTtsSynthesisLimiter.kt`（40 行，单文件） |
| 闭包 | `minimal`：**1 文件 / 40 行**，closureSha256 `232f294b462a5392a4e574ec2fe19bc1447f73b71ee3a654b6b86dc67d7b19cd`（`--root app` 缩根） |
| 边界 stub | 1 个：`kotlinx.coroutines.flow`（`MutableStateFlow` + `first{}` + `FlowScheduler` 手动泵，经 `--manual-extractions` 内联 content） |
| 场景 | **9 个 / 12 项**（窗口、并发计数、上/下界钳制、跨 sourceId 隔离、幂等释放、批量唤醒重检、取消、丢弃租约） |
| 转写产物 | `src/store.ts`（转写主体）、`src/replay.ts`（重放） |
| 适配输入 | `src/store-only/store.ts`（只喂转写主体，harness/replay 不进 `--fail-on-residual`） |
| 期望数字 | fidelity **100%（12/12 项、9/9 场景、MISSING 0）**；adapt 残留 **0**；diff-gate `needsReview=0`；case.ts `pass=true counts={pass:5,warn:0,fail:0,skip:0}` |

## 映射清单（L3，`node cli/arkts-query.ts --android <符号> --json` 实测）

| 平台符号 | 结果 | 本切片的处置 |
|---|---|---|
| `kotlinx.coroutines.flow.MutableStateFlow` | unmapped（0 命中） | 边界替身：`value` 读写 + 全局 waiter 表 |
| `kotlinx.coroutines.flow.first` | unmapped | 边界替身：`suspendCoroutineUninterceptedOrReturn` 注册 continuation，由 `pump()` 按登记顺序恢复 |
| `kotlinx.coroutines.flow`（包） | unmapped | 同上；TS 侧换成 `ResumePort` 回调 |
| `java.io.Closeable` | unmapped | TS 侧 `Lease`（幂等 `close()`） |
| `java.util.concurrent.atomic.AtomicBoolean` | unmapped | TS 侧 `boolean` 守卫（仅串行语义等价） |

汇总：**mapped 0 / manual-only 0 / unmapped 5**。全部按**平台边界替换**处理，不是逐行等价；
替换面收窄成 `AcquireReturn`/`AcquireResult`/`ResumePort` 三个窄类型，由宿主提供挂起与取消实现。

## 场景表（9 场景 / 12 项）

| 场景 | 断言 |
|---|---|
| `s1_take_and_release` | limit=2：前两个立即拿租约、第三个挂起；释放一个 → 挂起者拿到（`resumed=1`）；全部释放后新请求立即拿到 |
| `s2_clamp_low` | limit=0 与 limit=-5 都按 1 处理（第二个挂起） |
| `s3_clamp_high` | limit=99 按 8 处理（第 9 个挂起） |
| `s4_sources_isolated` | 不同 `sourceId` 各自 1 个配额，互不阻塞 |
| `s5_window_after_release` | 窗口由"响应流被消费/关闭"决定；释放后旧 waiter 先拿到，新请求（`w3`）仍挂起 |
| `s6_double_close` | 同一租约 close 两次只释放一次配额（幂等），`d4` 因此仍挂起 |
| `s7_partial_release` | limit=2 且三个等待：一次释放只让一个拿到（`resumed=3` 是"唤醒后重检"的真实次数）；再释放一个后 `pending=1` |
| `s8_cancel_waiter` | 挂起中的 waiter 被取消 → `CancellationSignalException`；已持有配额不受影响，释放后新请求正常 |
| `s9_dropped_lease` | 调用方拿到配额后不关闭：配额不自动回收（无超时/无泄漏回收），其它 source 不受影响 |

## 语义要点（TS 侧必须一致的四处）

1. **钳制**：`limit.coerceIn(1, 8)` 在每次检查时生效（0/负 → 1，>8 → 8），waiter 重检时仍用原 limit。
2. **窗口**：配额从 `acquire` 返回到 `Closeable.close()`，不是收到响应头就释放；`s6` 证明幂等关闭只释放一次。
3. **唤醒是"全部唤醒 + 各自重检"**：一次释放 bump 版本号后，所有 stale waiter 都被恢复；拿到配额的走人，
   没拿到的按新版本重新挂起——所以 `s7` 的 `resumed=3` 大于实际拿到配额的 1 个。
4. **取消与丢弃成本不同**：挂起 waiter 被取消会从等待队列移除（`s8`）；已发出的租约被丢弃则永久占配额（`s9`），
   上游实现没有兜底回收。

## 复现

```bash
node cli/case.ts --case http-tts-synthesis-limiter --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 120000 --json
# 期望 pass=true counts={pass:5,warn:0,fail:0,skip:0}

# 分步
node cases/http-tts-synthesis-limiter/prepare.mjs --refs /mnt/d/Project/legado-with-MD3/.refs
node cli/gen-golden.ts --lang jvm \
  --src /mnt/d/Project/legado-with-MD3/.refs/b2/http-tts-synthesis-limiter/closure-min \
  --main /mnt/d/Project/legado-with-MD3/.refs/b2/http-tts-synthesis-limiter/closure-min/Main.kt \
  --manual-extractions cases/http-tts-synthesis-limiter/manual-extractions.json \
  --out out/case/http-tts-synthesis-limiter/golden --json
node --experimental-strip-types cases/http-tts-synthesis-limiter/src/replay.ts > out/case/http-tts-synthesis-limiter/actual.json
node cli/verify-fidelity.ts --golden cases/http-tts-synthesis-limiter/golden.json \
  --actual out/case/http-tts-synthesis-limiter/actual.json --json
node cli/adapt-arkts.ts --src cases/http-tts-synthesis-limiter/src/store-only \
  --out out/case/http-tts-synthesis-limiter/ets --ets \
  --report out/case/http-tts-synthesis-limiter/adapt-report.json --fail-on-residual
```

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `44f0fcb1b1ec9d19a4ff4e4d8035a9af024f5a18b2fb2f33eaca0b4e0e86ee58` |
| `actual.json` | `44f0fcb1b1ec9d19a4ff4e4d8035a9af024f5a18b2fb2f33eaca0b4e0e86ee58`（与 golden 逐字节相同） |
| `harness/Main.kt` | `4e567e71c04b6ad975d7f4a5dded644778482758f7d0393074eaea9d08063d64` |
| `stubs/kotlinx_coroutines_flow.kt` | `8afef788df2042e8628b3a9bfdb13a71ea7b98914e1b23b1460719f09d4c865d` |
| `manual-extractions.json` | `55525f89f9fb5211241f73f6b9904e94838190a169ddbf009c3edaca24dae3a6` |
| `src/store.ts` = `src/store-only/store.ts` | `616af46a6c318d99ca27b0efd06323561690274160a7318266f11e532f6850a5` |
| `src/replay.ts` | `c9d7f9563462af4cda050142f3102830c52423f7a8bcd24e051116589591d93e` |

`prepare.mjs` 校验 `stubs/kotlinx_coroutines_flow.kt` 与 `manual-extractions.json` 的内联 `content`
逐字节一致（stub 单一真源），不一致直接 `exit 1`；闭包内的 `tools/`、`stubs/` 会被清掉（预置 stub 会让 gen-golden `exit 2`）。

## 未验证 / 证据边界

- 真实 `StateFlow` 的并发唤醒顺序、公平性、conflation 未覆盖：替身是**单线程 FIFO 手动泵**，`s7` 的 FIFO 结论只在该模型内成立。
- 真实协程取消（`coroutineScope` 传播、`CancellationException` 与 `finally` 交互）未覆盖；替身用 `cancelPending()` 显式模拟。
- 线程安全未验证：源实现依赖 `synchronized`，替身/harness 全为单线程。
- 上游未提供超时、配额回收、优先级或指标；本 case 把"丢弃租约不回收"（`s9`）当作要记录的既有语义，而不是缺陷修复。
- adapt 无变换（`diff-gate files=[]`）只说明 `store.ts` 结构已是 `.ets` 可接受形态，不代表它在鸿蒙工程里能编译（L5c 未执行）。
