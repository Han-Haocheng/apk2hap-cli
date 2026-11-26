# case: rss-repository（S 档切片：RSS 源仓库）

> **证据边界**：入口 160 行是**编排**——全部持久化经 `RssSourceDao`（Room DAO），删除路径委托 `SourceHelp.deleteRssSources`（走 `appDb` 的三个 dao + 缓存清理）。
> golden 证明的是入口自身语义：排序重编号（top/bottom/saveOrder/normalize）、分组增删与重命名（含实体 `addGroup/removeGroup` 的 `splitNotBlank([,;，；])` 语义）、空集合提前返回、enable/delete 的分支与调用顺序。
> 它**不证明** Room 的 SQL/事务/Flow 失效通知，也不证明 `SourceHelp` 的 18+ 校验、`ReadBook/AudioPlay` 运行时状态。

## 3c 可行性闸（本切片前置结论：**通过**）

| 指标 | 实测 | 阈值 | 结论 |
|---|---|---|---|
| 未解析外部库符号总数 | **4** | — | — |
| 符号族分布 | `kotlinx.coroutines` **3**、`splitties.init` **1** | 单族 ≥10 即 blocked | **不触发**（最大族 3） |
| 是否存在 Gson/OkHttp/Hutool 族 | **0 条**（未出现在 unresolved） | — | 无需网络/JSON 栈替身 |
| 替身需要复刻的**行为**体量 | ≈ 80 行（分组 split/去重/join + dao 记录） | ≥ 主体（includeLoc 351）即 blocked | **不触发**（约主体的 1/4） |
| coupled 体量 | 15 文件 / 5489 行 | 参考项 | 其中 ReadBook 2196 / AudioPlay 481 / AppDatabase 489 等**只被 SourceHelp 当类型或字段引用**，真正需要替身行为的只有 `RssSource.addGroup/removeGroup` 与 4 个 dao 的记录面 |

> 结论：闸门放行；但把「coupled 行数大 ≠ 替身语义大」这条判断记录在此，供 #24 参考。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/data/repository/RssRepository.kt`（160 行） |
| 闭包 | `minimal` + **缩根**：**18 文件**（include 3：RssRepository 160 / SourceHelp 175 / SourceType 16；coupled 15：RssSource 214、RssSourceDao 160、BookSource 334、BookSourcePart 81、BaseSource 352、AppDatabase 489、CacheManager 205、SourceConfig 45、Coroutine 254、NetworkUtils 304、EncoderUtils 51、StringExtensions 209、ToastUtils 114、AudioPlay 481、ReadBook 2196）。**无 `tools/` 路径**，3b 零删除 |
| 边界 stub | **17 个**（实体 4 / dao 2 / appDb / AppCacheManager / SourceConfig / Coroutine / ReadBook+AudioPlay / Context / splitties / IntDef / coroutines 2 / utils），只经 `--manual-extractions` 内联 content |
| 场景 | 18 个（四个 enabled 入口、flow 透传、getByKey、insert/update、redirect、top/bottom、disable、delete 双路径、saveOrder、normalize、setEnabled、分组增删、重命名、删组、极值） |
| 转写产物 | `src/rssRepository.ts`（492 行）+ `src/replay.ts`（171 行） |
| 期望数字 | fidelity **100%（18/18 项、18/18 场景）**；adapt 残留 **0**；case.ts `pass=true counts={pass:5,warn:0,fail:0,skip:0}` |

## 复现

```bash
node cli/case.ts --case rss-repository --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 300000 --json
# 实测 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

## ROI 实测（decision-rules §3，工具=transcribe-pack summary）

| 项 | 值 | 来源 |
|---|---|---|
| closureFiles | **18**（include 3 + coupled 15），≤20 | extract-closure `totals.files` |
| autoLines | **1** | transcribe-pack `summary.autoLines`（agentLines 318、androidApis 1、manualPoints 5、blockedFiles 0） |
| harnessLines | **227** | `harness/Main.kt` 实测行数 |
| stubCount | **17** | `manual-extractions.stubs` |
| manualPointCount | **5** | transcribe-pack `summary.manualPoints` |
| setupCost | 227 + 20×17 + 15×5 = **642** | harnessLines + 20×stub + 15×manualPoint |
| 准入判定 | **未通过**：1 ≥ 642 为假 | `autoLines ≥ setupCost` |
| 硬限制 | 不触发 | blockedFiles 0；无 JNI/动态反射；UI 0% |

**口径说明（供裁决，不自改判据）**：闭包唯一 androidApi 是 `SourceType` 的 `@IntDef`（unmapped），其余全是工程内符号 → autoLines=1。与全批其余切片同因，**系数未校准**（decision-rules §5）。判据与 golden 未改动。

## 映射清单（transcribe-pack androidApis + arkts-query 复核）

| 符号 | 用途 | 映射结果 | 类别 |
|---|---|---|---|
| `androidx.annotation.IntDef` | SourceType 注解 | — / null（pack 记 unmapped） | unmapped |
| `RssSourceDao` / `BookSourceDao` / `RssArticleDao` / `CacheDao` / `appDb` | 持久化边界（工程内） | 无映射行（非 Android API） | stub 处理 |
| `kotlinx.coroutines.Dispatchers` / `withContext` / `flow.Flow` | 调度与流 | arkts-query n=0 | unmapped |
| `splitties.init.appCtx` | 18+ 名单读取 | 无映射行 | stub 处理 |

- **mapped**：**0** 条。
- **manual-only**：**0** 条（pack 只给出 1 条 androidApi 且为 unmapped/null）。
- **unmapped**：IntDef + 协程三符号（+ 其余工程符号走 stub，不属于「外部库映射」）。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `70fc45c57f8c920f21161386e46f0d0c7d50943f33d043652ec04d2e9203d94c` |
| `actual.json` | `d5c543700d3b6e094a80d5eb42f7884bfcb53d13693fc79b53fdbcd03ca919e8` |
| `harness/Main.kt` | `ee4e498e24d507aab71a88457c2bc58833dd3056b68034909f091fbc08292609` |
| `manual-extractions.json` | `bba18d67683043f2a441cdd803658e18e247dc9b156be46701a9e882e069f8cc` |
| `src/rssRepository.ts` | `cd6ae3a6c9f5e907bd97ca445d4fbd9d76bd978e33a5176127e3095c1273ecd8` |
| `src/replay.ts` | `3e358de0544bb8a55a947e842aeb340e2cd409eb466b449b1e93882bd454b058` |
| `stubs/**`（17 文件聚合） | `e93dce3c41971e76897a28855d6633b99f84497db1dd0d429602acf63c1f8896` |

## 语义要点（TS 侧必须与原实现一致）

1. `getEnabledSources(searchKey, group)` 的优先级：searchKey 非空优先于 group，两者都空才走 `flowEnabled()`（s1 六次调用的顺序即证据）。
2. `topSources` = `minOrder - 1 - index`、`bottomSources` = `maxOrder + 1 + index`，且**先按 customOrder 升序排**再编号（s7：u3→9、u5→8；s8：u3→21、u5→22）。
3. `saveOrder`/`normalizeOrder` 都是 `index + 1`，区别是后者按 `dao.all` 的既有顺序（s12/s13）。
4. `deleteSources` 与 `deleteByIds` 都委托 `SourceHelp.deleteRssSources`：逐源 `rssSourceDao.delete` → `rssArticleDao.delete` → `cacheDao.deleteSourceVariables`，最后 `AppCacheManager.clearSourceVariables()`；**空的 id 集合直接返回、不碰 dao**（s10/s11）。
5. 分组语义有两套：实体 `addGroup/removeGroup` 用 `splitNotBlank([,;，；])`（去空白、去空项、去重、LinkedHashSet 保序），而 `renameGroup/deleteGroup/deleteGroups` 用**朴素 `split(",")`**——s15 与 s16/s17 的差异就是这条（"a,b" 加 "c" → "a,b,c"；删 "a" → "b"）。

## 未验证风险

- Room 完全替身：SQL、索引、`runInTransaction` 的真实回滚、Flow 失效通知均未覆盖。
- `SourceHelp` 的 18+ 名单逻辑（`splitties.appCtx.assets` + `EncoderUtils.base64Decode` + `NetworkUtils.getBaseUrl`）在本切片只参与编译，未被场景调用。
- `ReadBook`/`AudioPlay` 的 `bookSource` 运行时状态在替身里是空壳，`getSource` 的这两条前置分支未验证。
- 分组顺序依赖 Kotlin `toHashSet()` = LinkedHashSet 的插入序；若上游改成 `HashSet`（无序），golden 需重出。
