# case: regex-cast-store（S 档半自动切片 1）

> **证据边界（先读这条）**：本案 golden 由**内存 stub**（`io.legado.app.data.appDb` / DAO / 实体 / `kotlinx.coroutines` 的最小替身）驱动，
> 它证明的是「TS 转写与**这套 stub 语义**逐行一致」，**不等于**与原 Android 实现（Room + 真实协程调度）等价。
> 对外引用时必须带这句话；要拿到与原实现等价的证据，需要用真实 DAO 建 golden（另立案例）。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/help/readaloud/cast/RegexCastRuleStore.kt`（317 行）+ `CastPoolModels.kt`（67 行） |
| 闭包 | `minimal`：9 文件 / 1,892 行（默认 `package-complete` 会膨胀到 366 文件 / 45,720 行，40 倍） |
| 边界 stub | `appDb` / 4 个 DAO / 实体 / `Dispatchers.withContext` / `AppLog`，共 5 个文件 |
| 场景 | 11 个（分组树拉平含停用链、孤儿组归根、建组去重、重名拒绝、成环拒绝、删组不删规则、池名合并、hasRulesFor、effect 解析、缺音轨丢弃、停用组丢弃） |
| 转写产物 | `src/regexCastRuleStore.ts` 197 行 |
| 期望数字 | fidelity **100%（13/13 项、11/11 场景、0 MISSING）**；adapt 残留 **0**；diff needsReview **0** |

## 复现

```bash
# 全量（prepare → golden → replay → fidelity → adapt）
node cli/case.ts --case regex-cast-store --refs /mnt/d/Project/legado-with-MD3/.refs --json
# 期望：pass=true counts={pass:5,warn:0,fail:0,skip:0}

# 单步
node cases/regex-cast-store/prepare.mjs --refs /mnt/d/Project/legado-with-MD3/.refs
node cli/gen-golden.ts --lang jvm --src <refs>/s1/closure-min --main <refs>/s1/closure-min/Main.kt \
  --manual-extractions cases/regex-cast-store/manual-extractions.json --out out/case/regex-cast-store/golden --json
node --experimental-strip-types cases/regex-cast-store/src/replay.ts > out/case/regex-cast-store/actual.json
node cli/verify-fidelity.ts --golden cases/regex-cast-store/golden.json --actual out/case/regex-cast-store/actual.json --json
```

## 固定产物（sha256）

| 文件 | 行数 | sha256 |
|---|---|---|
| `golden.json` | 1（单行 JSON，11 场景 / 13 项） | `16e6d020e6a438df4d647d9de0c9c7f1dcb73a62611ae83ece8f69e9c677a624` |
| `src/regexCastRuleStore.ts` | 197 | `55fb79b0c2a04da198939eb0fa70ca415a10d1a1536d67a8660d94ca539017d8` |
| `harness/Main.kt` | ~200 | `52f5f0825589a4eb34da920ae8cef8a7ea03348a3f281f28b0a27b2ae824638a` |

## 踩过的三个坑（都已固化进 prepare / README）

1. **闭包里不能放 stub**：`gen-golden` 会判「与真实源码冲突」并 fail-closed（exit 2）。stub 只经 `--manual-extractions` 的内联 `content` 落到 `<out>/.src-manual`，闭包保持干净。`prepare.mjs` 因此显式 `rm -rf <closure>/stubs`。
2. **JVM golden 必须是 JSON**：`gen-golden` 只是把 harness stdout 原样写进 `golden.json`，而 `transcribe-pack --golden` 与 `verify-fidelity` 都要求 `[{scenario, pages:[{text}]}]`。harness 必须自己输出这个结构。
3. **harness 不要喂给 adapt**：`adapt-arkts --fail-on-residual` 会把 `replay.ts` 的 `inline-object-type` / `import-type-inline` 算成残留而假红。转写主体单独放 `src/store-only/`（`prepare.mjs` 生成）。
