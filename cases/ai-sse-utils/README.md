# case: ai-sse-utils（S 档切片：AI SSE 工具）

> **证据边界**：golden 由四组最小替身驱动 —— `com.google.gson`（8 个 Java 类 + 4 个 Kotlin 类：JsonElement/JsonObject/JsonArray/JsonPrimitive 树 + 递归下降解析 + Gson/GsonBuilder + TypeToken/JsonWriter/LinkedTreeMap）、
> `okhttp3.Response`/`okio.BufferedSource`、`kotlinx.coroutines`（Channel = UNLIMITED 同步缓冲；`launch` 即时执行、`coroutineScope` 直调）、`androidx.annotation.Keep`、6 个 rule 实体空壳。
> 它证明「TS 转写与**该替身语义**逐分支一致」，**不等于**与真实 gson/okhttp/kotlinx-coroutines 等价：真实 `launch` 是并发生产者 + 真挂起，替身是「先按 UNLIMITED 缓冲蓄满、再顺序消费」；取消/中断/背压语义不在本证据内。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/data/repository/ai/AiSseUtils.kt`（121 行） |
| 闭包 | `minimal`：**16 文件**（include 7 / coupled 9）；**3b 已删除 2 个 `tools/` 开头路径**（`cases/ai-task-manager/stubs/kotlinx_coroutines.kt`、`cases/coroutine/stubs/kotlinx_coroutines.kt`，是历史 case 的假协程运行时，非上游源码），剩 14 文件（include 5 = AiSseUtils 121 / AiModels 480 / TranslationConstants 54 / GsonExtensions 234 / MapExtensions 32 行） |
| 边界 stub | **18 个**，只经 `--manual-extractions` 内联 content 落进 `.src-manual`（闭包内无 stub） |
| 场景 | 11 个（SSE 基础成帧、多行 data、[DONE] 终止、trim、尾段冲刷、忽略非 data 行、读中断、JsonObject 取值与类型守卫、非法 JSON、错误消息优先级、reasoning 能力） |
| 转写产物 | `src/aiSseUtils.ts`（481 行）+ `src/replay.ts`（149 行） |
| 期望数字 | fidelity **100%（11/11 项、11/11 场景）**；adapt 残留 **0**；case.ts `pass=true counts={pass:5,warn:0,fail:0,skip:0}` |

## 复现

```bash
node cli/case.ts --case ai-sse-utils --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 300000 --json
# 实测 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

前置（闭包不在库里）：`extract-closure --root <legado> --entry app/src/main/java/io/legado/app/data/repository/ai/AiSseUtils.kt --out ${refs}/b2/ai-sse-utils/closure-min --minimal-closure`，随后按 3b 删掉两个 `tools/` 路径。

## ROI 实测（decision-rules §3，工具=transcribe-pack summary）

| 项 | 值 | 来源 |
|---|---|---|
| closureFiles | **16**（include 7 + coupled 9；3b 后剩 14） | extract-closure `totals.files` |
| autoLines | **74** | transcribe-pack `summary.autoLines`（agentLines 803、auto 9 / agent 43 槽、blockedFiles 0） |
| harnessLines | **151** | `harness/Main.kt` 实测行数（pack 按 basename 排除 Main.kt，不计入 autoLines） |
| stubCount | **18** | `manual-extractions.stubs` |
| manualPointCount | **47** | transcribe-pack `summary.manualPoints` |
| setupCost | 151 + 20×18 + 15×47 = **1216** | 公式 harnessLines + 20×stub + 15×manualPoint |
| 准入判定 | **未通过**：74 ≥ 1216 为假 | `autoLines ≥ setupCost`；`closureFiles ≤ 20` 满足 |
| 硬限制 | 不触发 | blockedFiles 0（`blockedFiles:0`）、无 JNI/动态反射（`java.lang.reflect.Type` 只是类型令牌）、UI 文件 0% |

**口径说明（供裁决，不自改判据）**：
1. 上位派单的预测量是 `closureFiles=16 / autoLines=88 / manualPoints=77`，那是在 **3b 之前**（闭包仍含两个 `tools/` 假协程桩）的口径；3b 删除后本报告实测 `autoLines=74 / manualPoints=47`，同一闭包口径下的可比数字以本表为准。
2. 与上一条切片一致：`summary.autoLines` 只统计命中 Android 等价映射的 import/调用行，纯 Kotlin/协程逻辑全落 agent 槽，因此该系数组合（20/15）会系统性否掉 S 档切片 —— **系数未校准**（decision-rules §5 的「首次实跑后校准」正是本场景），判据与 golden 均未改动。

## 映射清单（transcribe-pack androidApis 9 条 + arkts-query 逐符号复核）

| 平台符号 | 用途 | 映射（自动化） | 类别 |
|---|---|---|---|
| `com.google.gson.Gson` | `toJsonObject` 解析入口 | `JSON`（architecture/measured） | manual-only |
| `com.google.gson.JsonObject` | 载荷取值 | — / none/manual-only | manual-only |
| `okhttp3.Response` | SSE 流载体 | `http.HttpResponse`（architecture/inferred） | manual-only |
| `androidx.annotation.Keep` | AiModels 注解 | — / none/manual-only | manual-only |
| `java.io.InputStream` | GsonExtensions 流入口 | `fileIo.readSync(fd, buffer)`（method/inferred） | **mapped** |
| `java.io.InputStreamReader` / `OutputStream` / `OutputStreamWriter` | GsonExtensions 流包装 | — | unmapped |
| `java.lang.reflect.Type` | TypeToken 类型令牌 | — | unmapped |
| `com.google.gson.JsonElement` | Json 树基类 | arkts-query n=0 | unmapped |
| `okio.BufferedSource` | 行读取 | arkts-query n=0 | unmapped |
| `kotlinx.coroutines.channels.Channel` | 生产者/消费者缓冲 | arkts-query n=0 | unmapped |
| `kotlinx.coroutines.coroutineScope` / `launch` | 并发结构 | arkts-query n=0 | unmapped |

- **mapped**：1 条（`java.io.InputStream`，method/inferred）。
- **manual-only**：4 条（Gson / JsonObject / Response / Keep）。
- **unmapped**：9 条（含 arkts-query 复核为 n=0 的 5 个符号）。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `3ce5c6806b1536fbd070bd36f58208c900a15ec5521f8e9704f3281500cd453c` |
| `actual.json` | `3a3bc620cf1ac6db70ad2720b676d73125af667453c12d1d715fded0ca91b573` |
| `harness/Main.kt` | `ba566d06a2b5ceb72c9878ba2221c004e0736bcdc6631dc33990c46bf9ae90bb` |
| `manual-extractions.json` | `d8bd19093cdb3404f3b012137d2741a04787f35a19484040c90fc6808ee88911` |
| `src/aiSseUtils.ts` | `7d8c0daad283394eae08365c9d2c165725adf340cbb73b1544d49be5189cf362` |
| `src/replay.ts` | `4688b485171a88bba12d16e39e0ccee93e367fb3226514f51bf338780f097a72` |
| `stubs/**`（18 文件聚合） | `3e5587b1381a3f07bdf7b9db5a80dc9704bebe82aac75d43776147ecddcd125a`（`find stubs -type f | sort | xargs sha256sum | sha256sum`） |

## 语义要点（TS 侧必须与原实现一致）

1. **空行才是事件边界**；`data:` 后面的值只做 `trimStart`，整段 `join("\n")` 后再 `trim()`（s4：`data:   spaced  ` → `spaced`）。
2. `[DONE]` 只把循环标记为 `stopped`，**不产出**任何 item（s3）；流在无空行时结束，尾部 `dataLines` 仍要冲刷（s5）。
3. `readSseData` 的 `finally` 同时 `items.close()` 与 `response.close()`，异常路径也关闭（s7：`err=IllegalStateException|closed=true`）。
4. `extractApiErrorMessage` 优先级 `error.message` → `error.code` → 固定串 `AI provider returned an error`；`error` 不是对象时返回 null（s10）。
5. `toJsonObject` 用 `runCatching` 包裹：语法错误、空串、顶层数组一律 null（s9）；`getString` 对缺失键与 `JsonNull` 都返回 null（s8）。

## 未验证风险

- 协程替身把 `launch` 变成即时执行，**没有**覆盖真实并发下的交错、取消打断阻塞读、背压与 channel 关闭竞态；ArkTS 侧若要等价，需要真实 taskpool/异步模型与取消传播设计。
- `kotlinx.coroutines.*`、`okio.BufferedSource`、`com.google.gson.JsonElement` 均为 unmapped：adapt 残留 0 只表示「无可自动改写的规则命中」，不代表 ArkTS 已有等价实现。
- gson 替身只实现 `fromJson(JsonObject/JsonElement)`；GsonExtensions 里 `fromJsonObject<T>/fromJsonArray<T>` 等泛型入口在替身中抛 `JsonSyntaxException`（未被本切片场景调用，属证据边界）。
