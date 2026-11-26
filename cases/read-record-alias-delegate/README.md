# case: read-record-alias-delegate（S 档切片：未知作者阅读记录归属）

> **证据边界**：golden 由 6 个最小替身驱动（`Book`、`LocalPreferencesKeys`、`ReadRecordRepository`、`SettingsRepository`、
> `kotlinx.coroutines`（同步调度）、`kotlinx.coroutines.flow`（`first()` 折叠成同步取值））。
> 它证明「TS 转写与**替身语义**逐项一致」，**不等于**与真实 Room 仓储、DataStore Flow、真协程等价。
> 真实 SQL 合并、Flow 首值语义（冷流/热流、取消）与线程切换都未验证。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `ui/book/read/ReadRecordAliasDelegate.kt`（104 行）+ `data/entities/readRecord/`：`ReadRecordAliasDecision.kt`（33）+ `ReadRecordIdentity.kt`（24）+ `ReadRecord.kt`（16）= **4 文件 / 177 行** |
| 闭包 | `minimal`，**缩根到 `--root <repo>/app`**：`totals.files=8`（include 4 + coupled 4），**无 `tools/` 污染** |
| 3b 两法对比 | 见下「3b 口径对比」——缩根不删文件；全根会多拉 2 个案例 stub 且需手工清 manifest |
| 边界 stub | **6 个**：Book、LocalPreferencesKeys(+PreferenceKey)、ReadRecordRepository、SettingsRepository、kotlinx.coroutines(launch/CoroutineScope/runBlocking)、kotlinx.coroutines.flow(Flow/ValueFlow/first) |
| 注解剥离 | `ReadRecord.kt` 的 `androidx.room.Entity/ColumnInfo` 是 `removableImports`（annotation-only）→ 用 `--manual-extractions.replacements` 机械剥离（4 条替换：导入块 1、`@Entity` 1、`@ColumnInfo` 1+2 次） |
| 场景 | **12 个场景 / 15 项**（含多行 value、`\u0000`/`\u0001` 控制符） |
| 转写产物 | `src/readRecordAliasDelegate.ts`（343 行）+ `src/replay.ts` |
| 期望数字 | fidelity **100%（15/15 项、12/12 场景）**；adapt 残留 **0**；diff-gate `needs-review=0` |

## 3b 口径对比（同一 entry，两种 root）

| 方式 | root | totals | `tools/` 路径 | unresolved | 成本 |
|---|---|---|---|---|---|
| **缩根（本次采用）** | `<repo>/app` | **8**（include 4 + coupled 4） | **0** | 3（`CoroutineScope`/`launch`/`flow.first` 均 external） | 只需写 stub，**不动工具产物、不改 manifest** |
| 全根 | `<repo>` | 10（include 6 + coupled 4） | **2**：`cases/ai-sse-utils/stubs/coroutines/Coroutines.kt`、`cases/read-aloud-audio-store/stubs/androidxRoom.kt` | 1（只剩 `flow.first`） | 需删 2 文件 + 手工修 `.extract-closure-manifest.json`；且 coroutines 会被**案例替身**顶替成 resolved，语义上不可接受 |

结论：缩根多花 0 步、少 2 个假 include，代价是把 coroutines 显式登记为 external（本来也要自己写 stub）。**推荐后续切片统一用缩根。**

## 复现

```bash
# 1. 闭包（一次性，落 .refs；root 缩到 app）
node cli/extract-closure.ts --root /mnt/d/Project/legado-with-MD3/app \
  --entry src/main/java/io/legado/app/ui/book/read/ReadRecordAliasDelegate.kt \
  --out /mnt/d/Project/legado-with-MD3/.refs/b2/read-record-alias-delegate/closure-min \
  --report /mnt/d/Project/legado-with-MD3/.refs/b2/read-record-alias-delegate/closure-report.json --json

# 2. case 全量（prepare → golden → replay → fidelity → adapt）
node cli/case.ts --case read-record-alias-delegate --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 180000 --json
# 期望 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

## ROI 实测（切片级准入，decision-rules §3）

| 输入 | 值 | 来源 |
|---|---|---|
| `autoLines` | **3** | `transcribe-pack` summary（`auto=1`、`agentSlots=5`、`agentLines=144`、`androidApis=2`、`manualPoints=7`） |
| `manualPoints` | **7** | 同上 |
| `stubCount` | **6** | `manual-extractions.json` |
| `harnessLines` | **207** | `harness/Main.kt` |
| `closureFiles` | **8** | 缩根 `totals.files`（≤ 20 ✓） |

`setupCost = 207 + 20×6 + 15×7 = 207 + 120 + 105 = 432`

**判定：autoLines(3) ≥ setupCost(432) 不成立 → 不过 ROI。** `blockedFiles=0`；UI 文件 0（`ui/book/read` 下但是纯领域逻辑）；无 JNI/反射/原生依赖。
**处置**：按 decision-rules §5 系数仍是未校准初值；本 case 由 Lead 指派（「工具给 verdict，人定」）作为**行为基线**，
不得当作 ROI 自动化样本（已记入 #24 反例清单：3/432）。

## 映射清单（`arkts-query --android`，索引 counts: api 10,919 / rules 7 / platform 4 / mappings 131）

| 符号 | 查询结果 | 归类 |
|---|---|---|
| `androidx.room.Entity` | 0 hit | unmapped（且被 `removableImports` 判为 annotation-only，已剥离） |
| `androidx.room.ColumnInfo` | 0 hit | unmapped（同上） |
| `androidx.datastore.preferences.core.stringPreferencesKey` | 0 hit | unmapped（边界 `LocalPreferencesKeys` 只用 `.name`） |
| `kotlinx.coroutines.CoroutineScope` | 0 hit | unmapped |
| `kotlinx.coroutines.launch` | 0 hit | unmapped |
| `kotlinx.coroutines.flow.first` | 0 hit | unmapped |

mapped **0** / manual-only **0** / unmapped **6**。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `9be6d0fdc3154cd70444ea2f461d52fd0b53eea754c975b34bfe20c8ab6459e2` |
| `actual.json` | `9be6d0fdc3154cd70444ea2f461d52fd0b53eea754c975b34bfe20c8ab6459e2`（与 golden 逐字节相同） |
| `src/readRecordAliasDelegate.ts` | `fde9f60b76aef3e0b18067a42f852b8f77517f203fdc9be28debcd98e1ffe8fe` |
| `src/replay.ts` | `36cb68a63e47f4aeeaa608c76b0087c0613c7f562501b56bb020e0fcf0791fb6` |
| `harness/Main.kt` | `6c0a1d2bebda883c880bf2bc48f65cdc311b2dee0ab81fca066bd5c51d7e10a3` |
| `manual-extractions.json` | `79ec44357fb48245c9466ba56eda1b593772ac43c78342d7acccf7dff2107139` |
| `stubs/kotlinx_coroutines.kt` | `e2b047825dc449d5680c3e69fec424c37c3076b5c53941882ea1d4fade9cd897` |
| `stubs/kotlinx_coroutines_flow.kt` | `7d6ed3b273cc70f2298745295bb83c2bb2d996204a92c39dc7a16516f275428a` |
| `stubs/io_legado_app_data_entities_Book.kt` | `8e64861fa316a4a725dfe6b17b5b974c56026e8abb3117517c1380c7ee9b17d3` |
| `stubs/io_legado_app_data_local_preferences_LocalPreferencesKeys.kt` | `3b7a77c26389fa4930dd5e82213ded374401fad00e982f3b94fef59c0ab1973f` |
| `stubs/io_legado_app_data_repository_ReadRecordRepository.kt` | `ada1d80ef87c8e9840fcee1ddce5a514daa0e7046829d5740590746118a6580c` |
| `stubs/io_legado_app_data_repository_SettingsRepository.kt` | `1089924cdd3e53ebf91fe22eae026b9907a0c99cf671c53bf63849808c645b5e` |
| `prepare.mjs` | `a38bd759b8d88b0b4654d3394729acf179b9dfbc61b6cd760791946fcc284294` |

## 场景清单

| 场景 | 断言的行为 |
|---|---|
| `s1_dialog_active` | 已有对话框 → `check` 直接返回（不查库、不弹冲突） |
| `s2_author_blank` | 作者全角空格规范化后为空 → 视为未知作者跳过 |
| `s3_no_sources` | 无未知作者记录 → 不再查副本数（`copiesQueries=0`） |
| `s4_auto_merge` | 已存 merge 决定且副本唯一 → 自动按 `deviceId` 分组合并（d1×2、d2×1），不弹框 |
| `s5_ambiguous` | 同书名作者副本 >1 → 历史决定作废、弹冲突（readTime 求和 42） |
| `s6_resolve_merge_remember` | `resolve(true,true)`：关框、写 `key\u0001merge`、按设备合并；二次调用为空操作（`writes` 不变） |
| `s7_resolve_keep` | `resolve(false,true)`：写 `key\u0001keep`，不合并 |
| `s8_resolve_no_remember` | `resolve(true,false)`：不写偏好，但仍合并 |
| `s9_replace_old` | 记住决定时替换同键旧行、保留其它键、丢弃空行（`removeForKey` + `isNotBlank` 过滤） |
| `s10_clear` | `clearDecisions` 写入空串 |
| `s11_resolve_without_pending` | 无待处理项时 `resolve` 只关框（不写、不合并） |
| `s12_identity_codec` | `ReadRecordIdentity` 的空白折叠/首尾裁剪、`\u0000` 身份键、`encode/decode` 往返与错键/null、`removeForKey` |

## 未验证风险（不属本 case 证据面）

1. **协程与 Flow 是同步替身**：`launch` 立即执行、`Flow.first()` 直接读当前值；真实 DataStore Flow 的冷流/取消/线程语义、`scope.launch` 的并发顺序未验证。
2. **Room 仓储被进程内替身取代**：`getUnknownAuthorRecords` 的 SQL 过滤、`countShelfCopies` 的规范化查重、`mergeIndependentReadRecordsInto` 的事务合并都未验证；本 case 只证明 delegate 的**调用序列与参数**。
3. `ReadRecord.lastRead` 默认值在 TS 侧用 `Date.now()`（Kotlin `System.currentTimeMillis()` 等价），**未参与任何输出**。
4. `isNotBlank()` 在 TS 侧近似为 `trim().length > 0`（Kotlin 用 `Char.isWhitespace`）；本 case 的空白行样本一致，未覆盖 exotic 空白。
5. 适配层：`adapt-arkts --ets` 仅改扩展名（`transforms=0`、`residuals=0`）；`diff-gate` 配对 1 对、0 变更、`needs-review=0`（`files=[]` 表示无 hunk）。
6. TS 用正则字面量 `/[\p{Z}\s]+/gu` 表达 Kotlin `Regex("[\\p{Z}\\s]+")`；**ArkTS 的 Unicode 属性转义支持未验证**（L5c 未跑，已并入 #26 平台支持矩阵议题）。
