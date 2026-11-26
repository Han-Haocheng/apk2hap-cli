# case: ai-task-manager（S 档切片 3）

> **证据边界**：golden 由三个手写替身驱动——`kotlinx.coroutines`（同步 `launch`）、
> `kotlinx.coroutines.flow`（`Flow.read()` 按需读当前值）、`AiArtifact`（去 Room 注解的数据类）与
> 只保留 `upsertArtifact` 的 `AiArtifactGateway`。
> 它证明「TS 转写与**该替身语义**逐行一致」，**不等于**与原 Android 实现等价：
> 真实 `scope.launch` 是异步调度，golden 里"提交后立刻读快照就是终态"是替身特性，不是上游行为。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/domain/usecase/AiTaskManager.kt`（145 行）+ `data/entities/AiArtifact.kt`（36 行）+ `domain/gateway/AiArtifactGateway.kt`（24 行） |
| 闭包 | `minimal`：上游 **3 文件 / 205 行**（`AiTaskManager` 145 + `AiArtifact` 36 + `AiArtifactGateway` 24；`closureMode=minimal`） |
| 闭包报告口径 | `closure-min.json` 的 `totals.files=5 / loc=245`：其中 `include=3`（本切片 145 行 + 两个 sibling case 的 stub 11/29 行，它们是 `--root` 内的 `.kt`，被当成符号来源一并 include），`coupled=2`（两个 boundary 文件，不复制）。`prepare.mjs` 会删掉闭包里的 `tools/` 外来 stub，让闭包只剩 `AiTaskManager.kt`；`effectiveIncludeLoc=185` 即 145+11+29 |
| 边界 stub | 4 个：`kotlinx.coroutines`、`kotlinx.coroutines.flow`、`io.legado.app.data.entities.AiArtifact`、`io.legado.app.domain.gateway.AiArtifactGateway` |
| 场景 | 10 个 / 32 项（空状态、成功、失败、无 message 失败、观察端口选择、重试、状态重置、多任务聚合、取消、空串边界） |
| 转写产物 | `src/aiTaskManager.ts`（主体，进 `src/store-only/` 后过 adapt）、`src/replay.ts`（harness，不参与 adapt 残留） |
| 期望数字 | fidelity **100%（32/32 项、10/10 场景、missingScenarios=0）**；adapt 残留 **0**（1 文件仅 extension-rename）；golden `stable=true`、`runs=2` |

## 复现

```bash
# 闭包（3 文件 / 205 行；--minimal-closure 是默认口径，显式写出防回退）
node cli/extract-closure.ts --root /mnt/d/Project/legado-with-MD3 \
  --entry app/src/main/java/io/legado/app/domain/usecase/AiTaskManager.kt \
  --out /mnt/d/Project/legado-with-MD3/.refs/b1/ai-task-manager/closure-min \
  --report /mnt/d/Project/legado-with-MD3/.refs/b1/ai-task-manager/closure-min.json \
  --minimal-closure --json

# 一键复跑（prepare → golden → replay → fidelity → adapt）
cd /mnt/d/Project/legado-with-MD3/tools/arkts-port
node cli/case.ts --case ai-task-manager --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 120000 --json
# 期望 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `923f5c750e44973ec651e78a80ede2e9bed76bb30a5b129bf2b6db8fe89df53c` |
| `src/aiTaskManager.ts` | `1265fa330f1a40c633e13e9033ac990446a1115b8c50294999e5640dc8d5a2af` |
| `src/replay.ts` | `44ee0556e8c825e68f1136fa1ea84799f5442c513021aea3f8b0d3f44e1a01ab` |
| `harness/Main.kt` | `697d97150cc80e4d53f0a99989df031752539c0bc1a0325ff5d3e63f8a8d6e4a` |
| `manual-extractions.json` | `1c8d36f41041a6f589c9a6f3c1674081e5997dc1e82764b200c57129bae98c93` |
| `stubs/kotlinx_coroutines.kt` | `99edf882f4d36d9f2bf604621afe0c207cecfca527932620949de3fa5a3de330` |
| `stubs/kotlinx_coroutines_flow.kt` | `6f6a24a068c9d443e36793a11c694d6f2bc10990a72fe349b777fe620903e38b` |
| `stubs/ai_artifact.kt` | `12d1943b8a6a11ebba4fa890eabd4e452062d752e8d1455b226fe5f57d89924f` |
| `stubs/ai_artifact_gateway.kt` | `e09ef35b9d602c685438487ef9d5fba031b37e28e09a0fbf784f2a4a0109b0fa` |

## 语义要点（TS 侧必须一致的五处）

1. `withProgress` 让**终态快照继承 running 快照的 `reasoning` / `toolNames`**，但 `output` 用 work 的返回值：
   `s2` 的 mid 是 `out="preAB"`，final 是 `out="final"`。
2. `submit` 先 publish running（`toSnapshot(status=RUNNING)` 保留工件的旧 `output`/`errorMessage`）：
   `s6` 重试已失败工件时 mid 仍带 `err="old-error"`，成功终态才清空。
3. `errorMessage = localizedMessage ?: simpleName`：**空串不等于 null**。`s4` 取 `"RuntimeException"`，`s10` 取 `""`。
4. `observeBookTask` 是 `values.lastOrNull{...}`：Kotlin `Map + (k to v)` 与 JS `Map.set` 对**既有 key 都不改变插入顺序**，
   所以 `s5` 重跑 `a1` 之后仍然选 `a2`（最后插入者）。
5. 取消（`CancellationException`）不落库、不写失败：`s9` 的 upserts 只有 running 一条，快照停在 `st=1`。

## 边界 stub 的语义声明（Gold 的适用面）

| stub | 真实语义 | 替身语义 | 对 golden 的影响 |
|---|---|---|---|
| `kotlinx.coroutines.launch` | 异步调度，`submit` 立即返回 | 同步执行块（`startCoroutine`），`submit` 返回时已终态 | 观察不到"在跑中再提交同一 id"的分支（`takeIf isActive` 为真那条）；其余分支不受影响 |
| `CancellationException` | 取消协程，异常不外抛 | 捕获后吞掉（等同被取消的作业） | `s9` 记录的是"取消后快照停在 running"，与真实协程观感一致，但不是上游 catch-rethrow 的直接证据 |
| `Flow` | 冷流，需要 collect | `read()` 按需读当前值 | 只验证"读快照"的取值，不验证发射/背压/取消 |
| `Job.isActive` | 运行期为 true | 同步跑完即 false（`jobs` 表残留已完成 Job） | 同一 id 完成后再次 `submit` 会重跑（`s7`），这与真实实现的"完成即 remove"行为一致 |
| `AiArtifact` | Room 实体（`@Entity/@Index/@PrimaryKey`） | 同字段/同默认值/同 `STATUS_*` 常量的纯数据类 | 字段与常量语义一致；Room 持久化行为不在证据面内 |
| `AiArtifactGateway` | 4 个方法 | 只留 `upsertArtifact` | 另外 3 个查询方法本切片未调用，故未建模 |
