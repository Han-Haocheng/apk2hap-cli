# case: ai-chat-repository（S 档切片：AI 会话仓库）

> **证据边界**：入口 135 行是**纯编排**——所有持久化都委托 `AiChatDao`（Room DAO），三处 Flow 直接透传，没有任何自身状态。
> 因此 golden 只证明入口自身的编排语义：调用顺序（`saveRegeneratedMessage` 先取消同级再插入、`selectBranch` 先取消再选中、`deleteConversation` 先删消息再删会话）、
> 字段装配（`branchIndex` 取 `countBranches`、`isSelected`、`thinkingDuration`、`parentMessageId`）、`partsJson` 编码形态、以及 `newId` 的 `{prefix}_{32hex}` 形状。
> **不证明** Room DAO 的 SQL 语义、Flow 的收集/调度、kotlinx.serialization 的真实序列化。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/data/repository/AiChatRepository.kt`（135 行） |
| 闭包 | `minimal` + **缩根**：`--root <repo>/app` → **6 文件**（include 3：AiChatRepository 135 / AiMessageParts 178 / AiChatConversation 15；coupled 3：AiChatDao 85 / AiChatGateway 34 / AiChatMessage 24）。**闭包内没有 `tools/` 路径**（缩根生效，3b 无需删除任何文件） |
| 边界 stub | **9 个**（androidx.annotation.Keep / androidx.room×2 / kotlinx.serialization 注解 / Json / koroutines / flow.Flow / AiChatMessage / AiChatDao+DaoStub / AiChatGateway），只经 `--manual-extractions` 内联 content 落进 `.src-manual` |
| 场景 | 13 个（三个 observe 透传、getConversation、createConversation、saveMessage、saveRegeneratedMessage、selectBranch、selectBranch 缺消息、getBranches、branchCounts 转 Map、改标题、改推理等级、删除、空 parts） |
| 转写产物 | `src/aiChatRepository.ts`（395 行）+ `src/replay.ts`（174 行） |
| 期望数字 | fidelity **100%（13/13 项、13/13 场景）**；adapt 残留 **0**；case.ts `pass=true counts={pass:5,warn:0,fail:0,skip:0}` |

## 复现

```bash
node cli/case.ts --case ai-chat-repository --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 300000 --json
# 实测 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

前置（**缩根**，从源头避开历史 case 的桩被索引）：
```bash
node cli/extract-closure.ts --root /mnt/d/Project/legado-with-MD3/app \
  --entry src/main/java/io/legado/app/data/repository/AiChatRepository.kt \
  --out ${refs}/b2/ai-chat-repository/closure-min --minimal-closure
```

## ROI 实测（decision-rules §3，工具=transcribe-pack summary）

| 项 | 值 | 来源 |
|---|---|---|
| closureFiles | **6**（include 3 + coupled 3） | extract-closure `totals.files` |
| autoLines | **1** | transcribe-pack `summary.autoLines`（agentLines 302、auto 1 / agent 10 槽、blockedFiles 0、androidApis 3） |
| harnessLines | **191** | `harness/Main.kt` 实测行数（pack 按 basename 排除） |
| stubCount | **9** | `manual-extractions.stubs` |
| manualPointCount | **13** | transcribe-pack `summary.manualPoints` |
| setupCost | 191 + 20×9 + 15×13 = **566** | harnessLines + 20×stub + 15×manualPoint |
| 准入判定 | **未通过**：1 ≥ 566 为假 | `autoLines ≥ setupCost`；`closureFiles ≤ 20` 满足 |
| 硬限制 | 不触发 | blockedFiles 0；无 JNI/动态反射；UI 0% |

**口径说明（供裁决，不自改判据）**：闭包里 3 条 androidApis 分别是 `Room.Entity`（unmapped）、`Room.PrimaryKey`（architecture/inferred → 仍算 manual）、`androidx.annotation.Keep`（manual-only），
没有一条落在 `measured/inferred ∧ kind∈{symbol,method}`，所以 autoLines=1。该系数组合（20/15）在此必然判不过，**系数未校准**（decision-rules §5）。判据与 golden 未改动。

## 映射清单（transcribe-pack androidApis 3 条 + arkts-query 复核）

| 符号 | 用途 | 映射结果 | 类别 |
|---|---|---|---|
| `androidx.room.PrimaryKey` | AiChatConversation 主键 | `CREATE TABLE DDL`（architecture/inferred）→ 按规则归 manual | manual-only |
| `androidx.annotation.Keep` | AiMessageParts 注解 | — / none/manual-only | manual-only |
| `androidx.room.Entity` | AiChatConversation 表 | arkts-query n=0 | unmapped |
| `kotlinx.coroutines.flow.Flow` | 三个 observe 返回类型 | arkts-query n=0 | unmapped |
| `kotlinx.serialization.Serializable` / `json.Json` | partsJson 编解码 | arkts-query n=0 / n=0 | unmapped |
| `kotlin.uuid.Uuid` | newId 的随机源 | arkts-query n=0（stdlib 内，无需映射） | unmapped |
| `kotlinx.coroutines.Dispatchers` | withContext(Dispatchers.IO) | arkts-query n=0 | unmapped |

- **mapped**：**0** 条。
- **manual-only**：2 条（Room.PrimaryKey、Keep）。
- **unmapped**：6 条（Room.Entity、Flow、Serializable、Json、Uuid、Dispatchers）。

## 平台模式缺口（#25 第二次出现）

`AiMessageParts.kt` 带 `@Keep`、`AiChatConversation.kt` 带 `@Entity/@PrimaryKey`——jvm `platformPatterns` 未覆盖 `androidx.annotation.*` 与 `androidx.room.*`，这些注解必须打桩才能编译。
本次同样**不动上游源码**，只补 `stubs/annotation/{Keep,Room}.kt` 并登记 `boundarySymbols`；缺口本身留待上游补 platformPatterns。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `49f2f1dc6835f1529f9a13411915c3c813af31bdc112a3d24fcf401a616c7f5a` |
| `actual.json` | `e5a7f2755b4ed5e10d54ccf11950c53140bf028e77c099d717df6e36776b0d13` |
| `harness/Main.kt` | `a9e06f1baa2f095e7b43762ae9784bfe2dc3d0be5c9e60038434ba1d01b79fbd` |
| `manual-extractions.json` | `c6f6c5d9e9588760a5d92fb14db61cc81613e644260820782e068d6e78118fe7` |
| `src/aiChatRepository.ts` | `178c240117759e88cbb06a37fd5d7fc6f26ccfb67b356f4676e6bc6ff24343b1` |
| `src/replay.ts` | `6d8704504ac795b86518987a07fdae8bfb3c8f974a606ea2ee80f26871bc458f` |
| `stubs/**`（9 文件聚合） | `90995aec0f689855eb3b705b3fa2446509ef5303c7b085c4b05dc3b9ad326ddf` |

## 语义要点（TS 侧必须与原实现一致）

1. `saveRegeneratedMessage`：先 `countBranches` → `getBranches` → 逐个 `insertMessage(copy(isSelected=false))` → 再插新消息，`branchIndex = branchCount`（s5：branch=2，deselected=[b0, b1]）。
2. `selectBranch`：消息缺失或 `parentMessageId` 为空时**提前返回**、不写库（s7 只有一条 `getMessage`）；否则先取消同级再 `selectBranch(id)`（s6）。
3. `deleteConversation` 顺序固定：`deleteMessagesByConversation` → `deleteConversation`（s12）。
4. `partsJson` 形态：`[{"type":"text","text":"…"},{"type":"reasoning","text":"…"}]`，空 parts 编码为 `[]`（s4/s13）。
5. `newId` 形状 `{prefix}_{32 位小写十六进制}`：Uuid.random() 是真实随机源，harness 把 32 位十六进制统一归一成 `<id32>`，因此 golden 钉的是形状不是取值（s3/s4/s5/s13）。

## 未验证风险

- `AiChatDao` 是内存替身：Room 的 SQL、索引、REPLACE 冲突策略、Flow 失效通知全部未覆盖。
- `Flow` 替身是**标记接口**，仓库只透传不收集；收集/取消/背压语义不在证据面内，ArkTS 侧要按 `@ohos`/异步流另行设计。
- `kotlinx.serialization` 替身只实现 `encode`（decode 直接抛，由上游 `runCatching` 兜成空列表）；真实多态 discriminator/默认值省略策略未覆盖。
- `newId` 的随机性与去冲突（真实 UUID v4）未验证，只验证了前缀与去短横线形状。
