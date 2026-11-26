# case: whole-book-page-coordinator（S 档切片：整书页数估算）

> **证据边界**：golden 由 4 个最小替身驱动（`kotlinx.coroutines` 同步调度、`appDb`+DAO、`ExactChapterPageCountEntity`、
> `PageEstimateCalibration(Store)`）。它证明「TS 转写与**替身语义**逐项一致」，**不等于**与真实协程调度（真线程、真挂起、
> 取消点）、真实 Room 库、真实 SharedPreferences 等价。章节加载、StateFlow 消费、渲染回调都不在本 case 证据面内。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `ui/book/read/pageestimate/`：`WholeBookPageCoordinator.kt`（416）+ `WholeBookPageIndex.kt`（132）+ `PageEstimateConfig.kt`（164）+ `PageEstimateMetrics.kt`（110）+ `ExactChapterPageCountStore.kt`（81）+ `HeuristicPageEstimator.kt`（39）+ `ChapterPageEstimator.kt`（29）= **7 文件 / 971 行** |
| 闭包 | `minimal`：原始 `totals.files=13`（include 10 + coupled 3，2,248 行）；按 3b 删掉 3 个 `tools/arkts-port/cases/*/stubs/kotlinx_coroutines.kt`（案例 stub 污染索引）后 **include 7 / coupled 3 = 10 文件**，`closureFiles=10 ≤ 20` ✓ |
| 边界 stub | 4 个：`kotlinx.coroutines`（同步调度替身）、`appDb`+DAO、`ExactChapterPageCountEntity`、`PageEstimateCalibration`+接口+样本拟合（纯数学部分照抄上游）+ 进程内 Map 实现 |
| 场景 | **12 个场景 / 32 项**（见下） |
| 转写产物 | `src/wholeBookPageCoordinator.ts`（1,496 行）+ `src/replay.ts` |
| 期望数字 | fidelity **100%（32/32 项、12/12 场景）**；adapt 残留 **0**；diff-gate `needs-review=0` |

## 复现

```bash
# 1. 闭包（一次性，落 .refs）
node cli/extract-closure.ts --root /mnt/d/Project/legado-with-MD3 \
  --entry app/src/main/java/io/legado/app/ui/book/read/pageestimate/WholeBookPageCoordinator.kt \
  --out /mnt/d/Project/legado-with-MD3/.refs/b2/whole-book-page-coordinator/closure-min \
  --report /mnt/d/Project/legado-with-MD3/.refs/b2/whole-book-page-coordinator/closure-report.json --json
# 3b：闭包内出现 tools/ 路径（3 个案例 stub 被索引命中）→ 删除文件并从 manifest 去掉
# 2. case 全量（prepare → golden → replay → fidelity → adapt）
node cli/case.ts --case whole-book-page-coordinator --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 180000 --json
# 期望 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

## ROI 实测（切片级准入，decision-rules §3）

| 输入 | 值 | 来源 |
|---|---|---|
| `autoLines` | **56** | `transcribe-pack` summary（`auto=5`、`agentSlots=16`、`agentLines=886`、`androidApis=0`） |
| `manualPoints` | **18** | 同上 |
| `stubCount` | **4** | `manual-extractions.json` |
| `harnessLines` | **308** | `harness/Main.kt` |
| `closureFiles` | **10**（3b 后） | `extract-closure` 原始 `totals.files=13`，删 3 个 tools/ 文件 |

`setupCost = 308 + 20×4 + 15×18 = 308 + 80 + 270 = 658`

**判定：autoLines(56) ≥ setupCost(658) 不成立 → 不过 ROI。** `closureFiles=10 ≤ 20` ✓；`blockedFiles=0`；UI 文件 0；无 JNI/反射/原生依赖。
**处置**：本切片不具备自动转写准入（5 个 auto 符号只折算 56 行，16 个 agent 槽 886 行 + 18 个 manualPoint）。
按 decision-rules §5，系数 20/15 仍是**未校准初值**；本 case 由 Lead 指派执行（决策 D3 口径「工具给 verdict，人定」），
用途是把**估算/校正/索引递增**的行为固化成可重放基线，**不得当作 ROI 自动化样本**，也不构成对系数的校准依据。

## 映射清单（`arkts-query --android`，索引 counts: api 10,919 / rules 7 / platform 4 / mappings 131）

| 符号 | 查询结果 | 归类 |
|---|---|---|
| `android.content.SharedPreferences`（Calibration 边界） | → `preferences.Preferences`（symbol/measured） | mapped |
| `android.content.Context`（Calibration 边界 `appCtx`） | → `common.UIAbilityContext`（architecture/inferred） | mapped |
| `kotlinx.coroutines.CoroutineScope` | 0 hit | unmapped |
| `kotlinx.coroutines.Job` | 0 hit | unmapped |
| `kotlinx.coroutines.Dispatchers` | 0 hit | unmapped |
| `kotlinx.coroutines.withContext` | 0 hit | unmapped |
| `kotlinx.coroutines.CompletableDeferred` | 0 hit | unmapped |

mapped **2** / manual-only **0** / unmapped **5**。闭包内 `androidApis=0`（Android 面只在耦合边界里，已由 stub 取代）。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `4bb98658a188c5ba7df024b2dec6947ead65cf77099a46bfea2b86e3e8a20b70` |
| `actual.json` | `4bb98658a188c5ba7df024b2dec6947ead65cf77099a46bfea2b86e3e8a20b70`（与 golden 逐字节相同） |
| `src/wholeBookPageCoordinator.ts` | `7b77ee0f405696a742a2e0bc844e422da16fcd6cb293e4afcec18110c8990e8b` |
| `src/replay.ts` | `b622642a59fe905c5fdd004e6951cf59eb3a88a58b91b0df396f083906c4e4dd` |
| `harness/Main.kt` | `cd5095eac1872e8ba7827e995b3f113958cf3c3e4561431790a3b45d40f159e0` |
| `manual-extractions.json` | `fa31b3374f314f2a72d0f00510507741e67e0543b13b8cf755c79cd95495f984` |
| `stubs/kotlinx_coroutines.kt` | `43a9b456ad46e8ceae970e9dc7f50cd5cbcad89b29d6db4060ffce77343b95de` |
| `stubs/io_legado_app_data_AppDatabase.kt` | `e93ac39257872ea382e03fd2598b7d6380673861434767f5930ddcac20827349` |
| `stubs/io_legado_app_data_entities_ExactChapterPageCountEntity.kt` | `ff32b39878b40a595057df67dea56ae6948ef5b3526d278d3393e1abab1f3c70` |
| `stubs/io_legado_app_ui_book_read_pageestimate_PageEstimateCalibration.kt` | `583095b999825c4dfc4d616edbd2ab400a6eb299fd38591956ccd6f283ea3c13` |
| `prepare.mjs` | `fb595a6bc4c0c32377a5190dc6aa6e89db009b3077e61afeb7d0659625856b88` |

## 场景清单

| 场景 | 断言的行为 |
|---|---|
| `s1_estimate_total` | `requestEstimate` 走通：`layoutSignature`/`calibrationBucket` 64 位稳定哈希、未知长度取中位数回退、`hasEstimate`、`EstimateCompleted` 度量、`getState` 投影 |
| `s2_correct_chapter` | 单章校正：精确页数写入、后续总页数随之位移、`ChapterCorrected` 误差度量、精确页数落库 |
| `s3_fitted` | 4 次校正后最小二乘拟合生效（`fitted=true`，逐书桶 + 排版桶各 4 样本），全部精确后 `estimated=false` |
| `s4_update_length` | 未精确章长度更新 → 重估并位移；同值二次更新为 no-op（不触发 onStateChanged） |
| `s5_invalidate_exact` | 内容哈希变化使精确章失效：`invalidateExact` + 精确页数缓存删除 |
| `s6_pending_correction` | 估算初始化**进行中**到来的校正进 `pendingCorrections`，初始化完成后补应用（并参与拟合） |
| `s7_pending_length` | 初始化进行中到来的长度更新进 `pendingLengthUpdates`，初始化后补应用 |
| `s8_default_fallback` | 全部章节无内容长度且无回退长度 → `DEFAULT_CHAPTER_LENGTH=2000` |
| `s9_cached_exact` | 缓存精确页数按 `contentHash` 命中并被采用；哈希不匹配的条目被删除 |
| `s10_generation_guard` | 重新估算后代际前移：旧代际的校正/长度更新被丢弃 |
| `s11_await_clear` | `awaitInitialized` 成功/旧代际失败；`clear()` 后代际 +1、状态清空、旧代际 await 失败 |
| `s12_estimator_override` | 注入测试 estimator + 冷启动 `ceil`：2.5 → 每章 3 页 |

## 未验证风险（不属本 case 证据面）

1. **协程边界是同步替身**：`launch`/`withContext` 立即执行、无取消点、`CompletableDeferred.await` 只在已完成时返回（未完成直接抛错）。真实并发下的竞态、取消、`Dispatchers` 线程切换未验证。
2. **Long/浮点表示**：TS 用 `bigint` + `BigInt.asIntN(64, …)` 表达 Kotlin `Long`，Float 用 `Math.fround` 逐步折叠。golden 已逐位校验哈希/桶与页数，但 **ArkTS 对 `bigint`、`DataView` 的支持未验证**（L5c 编译未跑）。
3. `EstimateCompleted.durationMillis` 在 TS 侧恒为 0（golden 不打印该字段）；`ExactChapterPageCount.updatedAt` 写 0。
4. `LocalPageEstimateMetrics.export()` 的文本格式（浮点 repr、时间戳）**不在 golden 覆盖**。
5. `PageEstimateCalibration` 的样本拟合按上游纯数学照抄，但 SharedPreferences 持久化被进程内 Map 取代；桶键在真实实现里是 `toULong().toString(16)` 的字符串键，未覆盖。
6. 适配层：`adapt-arkts --ets` 仅改扩展名（`filesChanged=1`、`transforms=0`、`residuals=0`）；`diff-gate` 配对 1 对、0 变更、`needs-review=0`（`files=[]` 表示无 hunk）。
