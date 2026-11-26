# case: cache-download-state-store（S 档切片 2）

> **证据边界**：golden 由 `kotlinx.coroutines.flow` 的最小替身（`MutableStateFlow` + `update`/`asStateFlow` 扩展）驱动。
> 它证明「TS 转写与**该替身语义**逐行一致」，不等于与原 Android 实现（真实 StateFlow 并发语义）等价。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/model/cache/CacheDownloadStateStore.kt`（162 行）+ `CacheDownloadModels.kt`（77 行） |
| 闭包 | `minimal`：**2 文件 / 239 行**（全项目最便宜一档；候选表第 3 位） |
| 边界 stub | 1 个：`kotlinx.coroutines.flow`（12 行） |
| 场景 | 10 个（入队汇总、成功/失败位移、失败消息保持、清失败、章节进度 fraction、跨书汇总、clearRuntimeState 过滤、removeBook 重算、clear） |
| 转写产物 | `src/cacheDownloadStateStore.ts` |
| 期望数字 | fidelity **100%（11/11 项、10/10 场景）**；adapt 残留 **0** |

## 复现

```bash
node cli/case.ts --case cache-download-state-store --refs /mnt/d/Project/legado-with-MD3/.refs --json
# 期望 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `da4961fccd026150e20ea8a4feb3ca493cc441c771785ee7357a4fec3c9e599c` |
| `src/cacheDownloadStateStore.ts` | `cc59f0801ff0c6322b75cc67bfedf037a14d1801cb732d7181d2b2bb06593c2b` |
| `harness/Main.kt` | `e3fb61e51ccf129e71b94c6946de1c221c53eb04cff33ce514c28eca5d553c1f` |

## 语义要点（TS 侧必须一致的三处）

1. `totalFailure` 会**同时**累加 `failedIndices.size` 与「`failureMessage != null` 的书各 +1」，所以 `s5` 里清掉 failedIndices 后总数仍是 1。
2. `updateBookQueue` 只在三组都为 0/空时**保留**既有 `failureMessage`（`s4`），有队列就直接清空。
3. `clearRuntimeState` 先按「有 paused / failed / message」过滤书，再把留下的书归零并重算（`s8`）。
