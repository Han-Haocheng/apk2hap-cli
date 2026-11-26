# case: reader-session（S 档切片：阅读会话桥接）

> **证据边界**：golden 由 4 个最小替身（`ReadBook` / `LegacyReaderSnapshot` / `Book` / `kotlinx.coroutines.flow`）驱动。
> 它证明「TS 转写与**替身语义**逐项一致」，**不等于**与真实 `ReadBook`（2,196 行，协程 / DAO / 服务 / 朗读耦合）等价。
> 章节加载、进度写库、朗读跟随、渲染回调均未建模、未验证。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/model/ReaderSession.kt`（138 行）+ `app/src/main/java/io/legado/app/data/entities/BookProgress.kt`（21 行） |
| 入口修正 | 任务书给的 `feature/reader/core/ReaderSession.kt` **不存在**（`extract-closure`：entry 不存在；`feature/reader/core` 下无 Session 文件），实际入口为 `model/ReaderSession.kt` |
| 闭包 | `minimal`：include **2 文件 / 159 行**；报告 `totals.files=4`（另 2 个 coupled：`Book.kt` 515 行、`ReadBook.kt` 2,196 行） |
| 边界 stub | 4 个：`ReadBook`（object + CallBack）、`LegacyReaderSnapshot`、`Book`、`kotlinx.coroutines.flow`（SharedFlow/StateFlow 最小面） |
| 场景 | **11 个场景 / 13 项**（见下），全部确定性 |
| 转写产物 | `src/readerSessionStore.ts`（322 行）+ `src/replay.ts` |
| 期望数字 | fidelity **100%（13/13 项、11/11 场景）**；adapt 残留 **0**；diff-gate needs-review **0** |

## 复现

```bash
# 1. 闭包（一次性，落 .refs）
node cli/extract-closure.ts --root /mnt/d/Project/legado-with-MD3 \
  --entry app/src/main/java/io/legado/app/model/ReaderSession.kt \
  --out /mnt/d/Project/legado-with-MD3/.refs/b2/reader-session/closure-min \
  --report /mnt/d/Project/legado-with-MD3/.refs/b2/reader-session/closure-report.json --json

# 2. case 全量（prepare → golden → replay → fidelity → adapt）
node cli/case.ts --case reader-session --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 180000 --json
# 期望 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

## ROI 实测（切片级准入，decision-rules §3）

| 输入 | 值 | 来源 |
|---|---|---|
| `autoLines` | **0** | `transcribe-pack` summary（`auto=0`、`agentLines=141`、`androidApis=0`） |
| `manualPoints` | **6** | 同上 |
| `stubCount` | **4** | `manual-extractions.json` |
| `harnessLines` | **134** | `harness/Main.kt` |
| `closureFiles` | **4** | `extract-closure` `totals.files`（include 2 + coupled 2）|

`setupCost = harnessLines + 20×stubCount + 15×manualPointCount = 134 + 80 + 90 = 304`

**判定：autoLines(0) ≥ setupCost(304) 不成立 → 不过 ROI。** `closureFiles=4 ≤ 20` ✓；`blockedFiles=0`；UI 文件 0；无 JNI/反射/原生依赖。
**处置**：本切片不具备自动转写准入（4 个符号全部是 agent 槽，无一条 Android API 调用；转写是纯人工）。本 case 由 Lead 指派执行——「工具给 verdict，人定」（决策 D3 口径），保留用途是把**会话事件流 / 快照投影契约**固化成可重放基线，**不得当作 ROI 自动化样本**，也不构成对系数 20/15 的校准依据（系数仍为初值、未校准）。

## 映射清单（`arkts-query --android`，索引 counts: api 10,919 / rules 7 / platform 4 / mappings 131）

| 符号 | 查询结果 | 归类 |
|---|---|---|
| `kotlinx.coroutines.flow.MutableSharedFlow` | 0 hit | unmapped |
| `kotlinx.coroutines.flow.SharedFlow` | 0 hit | unmapped |
| `kotlinx.coroutines.flow.StateFlow` | 0 hit | unmapped |
| `kotlinx.coroutines.flow.asSharedFlow` | 0 hit | unmapped |
| `io.legado.app.model.ReadBook` | 0 hit | unmapped |
| `android.os.Parcelable`（`Book` 边界） | 0 hit | unmapped |

mapped **0** / manual-only **0** / unmapped **6**。查询面可用性反证：同命令 `RoomDatabase` 2 hit、`java.io.File` 2 hit、`SharedPreferences` 1 hit。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `b8e0770de2506708592921c4eb924dce0ddf07d102e4420763281762d1fc236b` |
| `actual.json` | `b8e0770de2506708592921c4eb924dce0ddf07d102e4420763281762d1fc236b`（与 golden 逐字节相同） |
| `src/readerSessionStore.ts` | `0cf082e5fdbe2d5784841caa45940b6fd614b05fc3918da8d5b0b3be5b1cee78` |
| `src/replay.ts` | `77d918705a215aff98cb43a5188de91a83090597c6ef5b4274dbec89fd3b1d59` |
| `harness/Main.kt` | `5cc1376822f895807a90a3d4bbb4fa9576323ca036bff36527b124fd26b643ea` |
| `manual-extractions.json` | `3969d381126d1884fd73b86b9b00a9939a87c7e5d6135578e5e0e7c9c4550487` |
| `stubs/kotlinx_coroutines_flow.kt` | `8165e36711153666361b6ddd86ee74df48af285581362882831bbb16debe932b` |
| `stubs/io_legado_app_model_ReadBook.kt` | `8832e20617bb4ba0f45387061943bfe1b39fffb34677d6eb7876bc91caec9931` |
| `stubs/io_legado_app_model_LegacyReaderSnapshot.kt` | `ae7d96831512f9c644db93053e4e868d26b3c97c03e66b117a91e143c2628533` |
| `stubs/io_legado_app_data_entities_Book.kt` | `0e020eeea5064bdf03c6dec7d4b23f24688a18ee12f8e322b77582655199fc35` |

## 场景清单

| 场景 | 断言的行为 |
|---|---|
| `s1_initial_state` | `state` 直接投影 `ReadBook.snapshot`（attach 前已可读，不维护副本） |
| `s2_emit_before_subscribe` | 无订阅者时 `tryEmit` 丢弃（`subs=0`、`dropped=1`）|
| `s3_two_events` | `upMenuView` → `StateInvalidated`；`notifyBookChanged` → `BookChanged` |
| `s4_chapter_list` | `loadChapterList(book)` 事件携带 `Book` |
| `s5_new_progress` | `sureNewProgress` 携带 `BookProgress`（含 `Book` 次构造的字段映射） |
| `s6_second_attach` | `register` 先对旧持有者 `notifyBookChanged` 再替换槽位（`q1` 末位多一个 `bookChanged`，`q2` 为空） |
| `s7_detached` | `detach` 后不再收事件（`q1` 冻结），新持有者继续收 |
| `s8_move_and_viewport` | `moveToChapter`/`updateViewport` 委托到受控 mutator，快照 `ch/pos` 随之发布 |
| `s9_next_prev` | 末章 `nextChapter` 失败不发布（`afterFail` 与 `atLast` 相同）；`previousChapter` 成功并触发 `upMenuView` |
| `s10_is_current` | `isCurrentBook` 委托 `ReadBook.book?.bookUrl` 相等判定 |
| `s11_empty_state` | 清空 book 后快照归一（`bookUrl=null`） |

## 未验证风险（不属本 case 证据面）

1. 真实 `MutableSharedFlow(replay=0, extraBufferCapacity=16)` 的挂起收集、缓冲与背压未建模：替身把「有订阅者」简化为同步入队，`tryEmit` 恒返回 true。
2. `ReadBook` 的持久化与副作用（`saveRead`、`loadContent`、`publishSnapshot` 的 StateFlow 去重、朗读/渲染回调）未建模。
3. `ReaderSession.state` 是 `StateFlow`，上游对相等值去重；替身 `StateFlow.set` 不去重（本次场景无相等重复发布，未触发差异）。
4. 适配层：`adapt-arkts --ets` 仅改扩展名（`filesChanged=1`、`transforms=0`、`residuals=0`）；`diff-gate` 配对 1 对、变更 0 文件 / 0 行、`needs-review=0`（`files=[]` 表示无 hunk，不是没比较）。
5. ArkTS 编译 / 可达性（L5c/L6b）不在本 case 的 5 个 stage 内，未跑 hvigor。
