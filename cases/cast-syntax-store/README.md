# case: cast-syntax-store（S 档切片：多角色标记语法 Store）

> **证据边界**：入口 105 行 + `CastSyntax` 108 行全部是 include（无 coupled 文件），所以 golden 覆盖的是**真实实现**：
> prefs 读写的默认值/缓存失效、四类符号校验、标记生成与真实正则解析（含 `.`/`,`/`、` 单字符等价分隔）、holder 推送。
> 两个边界替身只替换平台面：`android.content`（Context/SharedPreferences，内存真存储）与 `org.koin.core.context`（DI 取 Context）。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/help/readaloud/cast/CastSyntaxStore.kt`（105 行）+ `feature/reader/core/cast/CastSyntax.kt`（108 行） |
| 闭包 | `minimal` + **缩根**：**2 文件 / 213 行**（include 2 / coupled 0；`coupledLoc=0`），无 `tools/` 路径 |
| 边界 stub | **2 个**：`android/content/Content.kt`（Context + 内存 SharedPreferences，apply/commit 同步生效）、`koin/GlobalContext.kt`（Koin 注册表 + GlobalContext.install） |
| 场景 | 9 个（默认值与 holder、config、缓存语义+save、四类校验、preview、标记生成与解析、非法保存不落库、合法保存落库、换 Context 后缓存优先） |
| 转写产物 | `src/castSyntaxStore.ts`（317 行）+ `src/replay.ts`（143 行） |
| 期望数字 | fidelity **100%（9/9 项、9/9 场景）**；adapt 残留 **0**；case.ts `pass=true counts={pass:5,warn:0,fail:0,skip:0}` |

## 复现

```bash
node cli/case.ts --case cast-syntax-store --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 300000 --json
# 实测 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

## 3c/3d 可行性闸（前置结论：**通过**）

| 指标 | 实测 | 阈值 | 结论 |
|---|---|---|---|
| 未解析外部符号 | **3 个**：`android.content.Context`、`android.content.SharedPreferences`、`org.koin.core.context.GlobalContext` | 单族 ≥10 blocked | **不触发**（android.content 2、org.koin.core 1） |
| 需手写替身的行为量 | ≈ 150 行（内存 prefs + Koin 注册表） | 与主体 213 行同量级但**语义面窄**（无 IO/网络/并发） | 通过 |
| `manualExtractions`（extract-closure 视角） | **0**（无 coupled 文件） | ≥8 blocked（3d） | **不触发**；2 个桩由 unresolved 驱动，非 coupled |

> 与派单预估的差异：派单写「需 AndroidX 2 + koin 1」，实测闭包里**没有 androidx.***（`CastSyntax.kt` 无注解），真实缺口是 `android.content` 2 + `org.koin.core` 1。以实测为准。

## ROI 实测（decision-rules §3，工具=transcribe-pack summary）

| 项 | 值 | 来源 |
|---|---|---|
| closureFiles | **2** | extract-closure `totals.files` |
| autoLines | **0** | transcribe-pack `summary.autoLines`（agentLines 186、androidApis 2、manualPoints 7、blockedFiles 0） |
| harnessLines | **141** | `harness/Main.kt` |
| stubCount | **2** | `manual-extractions.stubs` |
| manualPointCount | **7** | `summary.manualPoints` |
| setupCost | 141 + 20×2 + 15×7 = **286** | harnessLines + 20×stub + 15×manualPoint |
| 准入判定 | **未通过**：0 ≥ 286 为假 | `autoLines ≥ setupCost` |
| 硬限制 | 不触发 | blockedFiles 0；无 JNI/反射；UI 0% |

**口径说明（供裁决，不自改判据）**：唯一 `measured` 映射是 `SharedPreferences → preferences.Preferences`，但它是 `symbol` 级映射，不算 `auto` 行；`Context → common.UIAbilityContext` 是 architecture/inferred → manual。故 autoLines=0。**系数未校准**（decision-rules §5），判据与 golden 未改动。

## 映射清单（transcribe-pack androidApis 2 条 + arkts-query 复核）

| 符号 | 用途 | 映射结果 | 类别 |
|---|---|---|---|
| `android.content.SharedPreferences` | prefs 读写 | `preferences.Preferences`（symbol/measured） | **mapped** |
| `android.content.Context` | 取 prefs / Koin 注入 | `common.UIAbilityContext`（architecture/inferred） | manual-only |
| `org.koin.core.context.GlobalContext` | DI 容器取 Context | arkts-query n=0 | unmapped |

- **mapped**：1 条（SharedPreferences→preferences.Preferences）。
- **manual-only**：1 条（Context→UIAbilityContext）。
- **unmapped**：1 条（Koin GlobalContext；ArkTS 侧用 `@ohos` 显式注入替代）。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `94b82cdc40a6199f0df7a97dd703000718389d730a9fa9ab4579a547ba6eb8c5` |
| `actual.json` | `988d082ed8f02786e2e78204713ce1072e27865e34afa03fb340250d6aea2c06` |
| `harness/Main.kt` | `55a772b30da0fdef8b9dc252f2322b5ce67abd3fe5d41723098e30520986a99d` |
| `manual-extractions.json` | `ed9fad060bf068f95531e0779b34a3e1b07ecffef4442276b27d7e9c14849603` |
| `src/castSyntaxStore.ts` | `98700b6d84e2d0bedbfd8f72731c493deb2cc2abb87d4ce09e5ad3a98b8e2d86` |
| `src/replay.ts` | `3388995c565e4316aa27b0c25f968ef26faffebea709b595b4776224b99acb6e` |
| `stubs/android/Content.kt` | `fe5e3e998a5d8bbb5aca17a048440e0c6759bb7cc8280bf814834b86108eca0e` |
| `stubs/koin/GlobalContext.kt` | `21cfd9422e2fb5e02e17361116f4698053ecbfa99e0935ed89bc788f35fc051b` |

## 语义要点（TS 侧必须与原实现一致）

1. `current()` 有三层：`cached` 命中直接返回；否则 `synchronized` 内再取一次 prefs（`getString(key, default) ?: default`），并把结果推给 `CastSyntaxHolder.current`。
2. **缓存优先于 prefs**：绕过 Store 直接改 prefs，`current()` 仍是旧值（s3 `afterDirectMark=<<`）；`save()` 成功后 `cached=null` 再 `current()`，值才更新（s3 `afterSave=[[]]{{}}`；s9 换新 Context 仍读到缓存）。
3. `validate` 顺序：空白 → `EMPTY`；长度 > `MAX_SYMBOL_CHARS(4)` → `TOO_LONG`；池符号与包裹符号相同 → `DUPLICATED`；四值有重复 → `DUPLICATED`（s4）。
4. `save` 校验失败即返回错误码、**不写 prefs**（s7 的 `keysSame=true`）。
5. 标记正则的禁列 = 四符号字符 + `ALT_SEPARATORS(.,、)` + 引号/换行/`&`/`｜`/`|`/`，且字符类内先做 `\\]^-[\` 转义；解析同时接受 `名（池）` 与 `名.池`（s6 `parsedAlt=王五/男青年`），名字含引号时 `markerText` 返回 null。

## 未验证风险

- `SharedPreferences` 是内存替身：真实 XML 落盘、跨进程可见性、`apply()` 异步刷盘未覆盖（本替身 apply 同步生效）。
- Koin 是注册表替身：作用域/模块/懒加载未覆盖；`GlobalContext.get().get<Context>()` 之外的 API 不存在。
- `synchronized(this)` 在单线程 harness 下无竞争，双检锁语义未被真正并发验证。
- ArkTS 侧：`preferences.Preferences` 需要异步 API，`CastSyntaxStore.current()` 的同步签名在 ArkTS 上要改异步或预加载，本切片未验证该改动。
