# case: book-knowledge-repository（S 档半自动切片）

> **证据边界**：golden 由 3 个手写边界 stub 驱动（`kotlinx.coroutines` 的 `Dispatchers.IO`/`withContext`、
> `io.legado.app.data.entities` 的 5 个数据类、`io.legado.app.data.dao` 的 `BookKnowledgeDao`）。
> 它证明「TS 转写与**该替身语义**逐项一致」，**不等于**与原 Android 实现等价：真实 Room/DAO SQL、
> 真实协程调度、数据库约束与并发都在证据范围外。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/data/repository/BookKnowledgeRepository.kt`（142 行） |
| 闭包 | `minimal`：**4 文件 / 582 行**（include 2 = 142+73；coupled 2 = 174+193），closureSha256 `a1c13176cf6b879caf7d231c053be9ca9e12736b95cd1a5bc54a69c55ccd45c2` |
| 闭包 root | `--root <repo>/app` 缩根（整仓 root 会把 `tools/arkts-port/cases/*/stubs/*.kt` 当源码索引进闭包） |
| 边界 stub | 3 个（215 行：coroutines 9 / entities 145 / dao 61），无 replacement |
| 场景 | 12 个 / 13 项（搜索/列取/单取、事记与关系、全书关系、知识检索、大纲、5 类 upsert、删除扇出两档、单条删除） |
| 转写产物 | `src/store.ts`（197 行）、`src/replay.ts`（210 行） |
| 期望数字 | fidelity **100%（13/13、12/12、MISSING 0）**；adapt 残留 **0**；diff 漂移全 0；case.ts `pass=true counts={pass:6,warn:0,fail:0,skip:0}` |

## 复现

```
# 0) 闭包（一次性）
cd tools/arkts-port
node cli/extract-closure.ts --root /mnt/d/Project/legado-with-MD3/app \
  --entry src/main/java/io/legado/app/data/repository/BookKnowledgeRepository.kt \
  --out /mnt/d/Project/legado-with-MD3/.refs/b2/book-knowledge-repository/closure-min \
  --report /mnt/d/Project/legado-with-MD3/.refs/b2/book-knowledge-repository/closure-min.json --json

# 1) 全链路（prepare → golden → replay → fidelity → adapt → diff）
node cli/case.ts --case book-knowledge-repository --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 180000 --json
```

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `a03711ef80cfeacd4ac6f8824e488acf17ceaeaf8eb63db0ea55de7449973cb3` |
| `actual.json` | `d7a4c5e227daf92e3aa1f96bc139c6121f8506f4f75318699fe552ba2240ea53` |
| `src/store.ts` | `9d595586ca6ab5588353586d986091d20da6006947cbb4650831109120d0d2cc` |
| `src/replay.ts` | `62159a81ee7fc7503155a2b3e1d9b60952b6b4323255fcef6bbdad18243f11d9` |
| `harness/Main.kt` | `eba34f37cc3637373a575522ac31bf5977fdb13b4a79828c99eb56c00351ef89` |

## 边界 stub

| 文件 | 行 | 替身语义 |
|---|---|---|
| `stubs/kotlinx_coroutines.kt` | 9 | `Dispatchers.IO` 空分发器 + `withContext` 直接调用块（无真挂起） |
| `stubs/entities_BookKnowledge.kt` | 145 | 5 个数据类：保留字段/默认值/companion 常量，去掉 Room 注解；时间戳默认 0L（确定性） |
| `stubs/dao_BookKnowledgeDao.kt` | 61 | `BookKnowledgeDao` 17 个 suspend 方法签名，去掉 `@Dao/@Query/@Insert` |

## L3 平台符号映射（`arkts-query --android`）

| 符号 | 命中 | 登记类 | 备注（工具原始备注） |
|---|---|---|---|
| `kotlinx.coroutines.Dispatchers` | 0 | manual | 无等价映射，ArkTS 侧用任务/Worker 模型 |
| `kotlinx.coroutines.withContext` | 0 | manual | 同上 |
| `androidx.room.Dao` | 1 | manual | `none/manual-only`：「无注解处理器，DAO 接口方法逐条改写为 RdbStore 调用」 |
| `androidx.room.Query` | 1 | manual | `none/manual-only`：「SQL 原样搬运，参数绑定需手改」 |
| `androidx.room.Entity` | 0 | manual | 建表由 RdbStore 手工建 |

mapped 0 / manual 5 / blocked 0（`kind=none` 与 `manual-only` 都计人工迁移，不是 blocked）。

## ROI（切片级，非工程级 13.1%）

| 指标 | 值 |
|---|---|
| autoLines / agentLines / blockedLines | 0 / 195 / 0 |
| agentSlots / manualPoints / rules | 2 / 3 / 3 |
| setupCost（stub 215 + harness 248）÷ 转写 197 行 | ≈ 2.35 —— **系数未校准**，仅作量级参考，不参与门禁 |
| 成本结构 | 转写主体极薄（薄转发 + 夹取），但 DAO/实体替身比主体还长；此类「薄仓储」ROI 明显差于含算法的切片 |

## 未验证 / 风险

1. DAO 是纯记录替身：Room 注解、SQL 语义（`status != STATUS_DELETED`、`coalesce` 排序、唯一索引冲突）全部未执行，
   golden 只覆盖「参数夹取 / 去空白 / 删除扇出顺序」这层行为。
2. `withContext(Dispatchers.IO)` 在 stub 里是直接调用：线程切换、取消、异常传播路径未验证；真实实现
   若在 IO 线程抛错，包装/传播语义不在证据内。
3. 实体时间戳默认改成 0L 以保确定性：真实 `System.currentTimeMillis()` 默认值行为未覆盖（本切片不读这些字段）。
