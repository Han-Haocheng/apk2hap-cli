# case: okhttp-utils（S 档切片：OkHttp 胶水）

> **证据边界（本切片最重的一档）**：入口 202 行的输入/输出面**全部是 okhttp3**——`OkHttpClient/Call/Callback/Request/Response/ResponseBody/HttpUrl/MediaType/FormBody/MultipartBody/RequestBody`，
> 加上 `okio`（source/buffer）与 `okhttp3.internal.http.RealResponseBody`。这些全部是边界替身：本 case 用一个**同步 fake client**（`enqueue` 立即回调、按队列返回预置响应）替代真实网络栈。
> 因此 golden 证明的是「**请求构造与响应解码逻辑**」：URL/query 拼装、表单/多部分/JSON body 形态、header 叠加、BOM 与 charset 优先级、zip 解压分支、retry 关闭旧响应并重发、`await()` 的异常传播、`StrResponse` 字段读取。
> 它**不证明**真实 okhttp 的网络行为、连接池、超时、取消、真实 deflate 流式解压、真实 gson 反射序列化。

## 范围

| 项 | 值 |
|---|---|
| 上游 | `app/src/main/java/io/legado/app/help/http/OkHttpUtils.kt`（202 行）+ `StrResponse.kt`（89 行，include） |
| 闭包 | `minimal` + **缩根**：`--root <repo>/app` → **15 文件**（include 5：OkHttpUtils 202 / StrResponse 89 / GsonExtensions 234 / MapExtensions 32 / Utf8BomUtils 38；coupled 10：6 个 rule 实体 + EncodingDetect 98 / FileDocExtensions 439 / StringExtensions 209 / UriExtensions 360）。**无 `tools/` 路径**，3b 零删除 |
| 边界 stub | **19 个**（gson 8 Java + 4 Kotlin、6 个 rule 实体、androidx.annotation.Keep、okhttp3 模型、okhttp3.internal.http、okio、kotlinx.coroutines 同步 continuation、EncodingDetect），只经 `--manual-extractions` 内联 content 落进 `.src-manual` |
| 场景 | 18 个（显式编码 / content-type charset / BOM / EncodingDetect、zip 与普通 decompressed、addHeaders、get ×3、postForm ×2、postMultipart、postJson、retry、全失败、await 异常、responseBody/StrResponse、StrResponse 本地构造） |
| 转写产物 | `src/okHttpUtils.ts`（690 行）+ `src/replay.ts`（253 行） |
| 期望数字 | fidelity **100%（18/18 项、18/18 场景）**；adapt 残留 **0**；case.ts `pass=true counts={pass:5,warn:0,fail:0,skip:0}` |

## 复现

```bash
node cli/case.ts --case okhttp-utils --refs /mnt/d/Project/legado-with-MD3/.refs --timeout 300000 --json
# 实测 pass=true counts={pass:5,warn:0,fail:0,skip:0}
```

前置（缩根）：`extract-closure --root /mnt/d/Project/legado-with-MD3/app --entry src/main/java/io/legado/app/help/http/OkHttpUtils.kt --out ${refs}/b2/okhttp-utils/closure-min --minimal-closure`。

## ROI 实测（decision-rules §3，工具=transcribe-pack summary）

| 项 | 值 | 来源 |
|---|---|---|
| closureFiles | **15**（include 5 + coupled 10；派单预测量 13，差异来自 6 个 rule 实体 + 3 个 utils 被 GsonExtensions 拖入） | extract-closure `totals.files` |
| autoLines | **0** | transcribe-pack `summary.autoLines`（agentLines 533、auto 0 / agent 31 槽、blockedFiles 0、androidApis 16） |
| harnessLines | **231** | `harness/Main.kt` 实测行数（pack 按 basename 排除） |
| stubCount | **19** | `manual-extractions.stubs` |
| manualPointCount | **36** | transcribe-pack `summary.manualPoints` |
| setupCost | 231 + 20×19 + 15×36 = **1151** | harnessLines + 20×stub + 15×manualPoint |
| 准入判定 | **未通过**：0 ≥ 1151 为假 | `autoLines ≥ setupCost`；`closureFiles ≤ 20` 满足 |
| 硬限制 | 不触发 | blockedFiles 0；无 JNI/动态反射；UI 0% |

**口径说明（供裁决，不自改判据）**：本切片 16 条 androidApis 里，`java.io.File`/`ZipInputStream`/`InputStream` 是 mapped（fileIo/zlib），但 okhttp 全家（`OkHttpClient→rcp.createSession`、`Request→http.HttpRequestOptions`、`Response→http.HttpResponse`、`Gson→JSON`）都是 `architecture` 类映射 → 按规则一律算 manual，因此 autoLines=0。
这正是「系数未校准」（decision-rules §5）的极端样本：**映射存在但不等于可机械替换**。判据与 golden 未改动。

## 映射清单（transcribe-pack androidApis 16 条 + arkts-query 复核）

| 符号 | 用途 | 映射结果 | 类别 |
|---|---|---|---|
| `java.io.File` | multipart 文件体 | `fileIo`（symbol/inferred） | **mapped** |
| `java.util.zip.ZipInputStream` | decompressed() 解压 | `zlib.decompressFile`（symbol/inferred） | **mapped** |
| `java.io.InputStream` | GsonExtensions 流入口 | `fileIo.readSync(fd, buffer)`（method/inferred） | **mapped** |
| `java.nio.charset.Charset` | text() 解码 | `util.TextDecoder.create`（method/inferred） | **mapped（arkts-query 补充）** |
| `okhttp3.OkHttpClient` | newCallResponse 载体 | `rcp.createSession`（architecture/measured） | manual-only |
| `okhttp3.Request` / `Response` | 请求/响应模型 | `http.HttpRequestOptions` / `http.HttpResponse`（architecture） | manual-only |
| `com.google.gson.Gson` | multipart 兜底序列化 | `JSON`（architecture/measured） | manual-only |
| `androidx.annotation.Keep` | StrResponse 注解 | — / none/manual-only | manual-only |
| `java.io.IOException` | await 异常 | arkts-query n=0 | unmapped |
| `okio.BufferedSource` | source().buffer() | arkts-query n=0 | unmapped |

- **mapped**：4 条（File、ZipInputStream、InputStream、Charset）。
- **manual-only**：5 类（OkHttpClient、Request、Response、Gson、Keep）。
- **unmapped**：IOException、okio.BufferedSource 等。

## 固定产物（sha256）

| 文件 | sha256 |
|---|---|
| `golden.json` | `2d509d3557f6287a9ad328aead95e7988b64976cbc7f81886c4cbae6d466197e` |
| `actual.json` | `49a6309497d0cb06b712ae9faf0cf2ba70dc3fce0361f73f52ccb868efa30c94` |
| `harness/Main.kt` | `81c7e7b743edef6d8a32ba7fbde12ab736bbc6ae7a7648017f8d5f06af095171` |
| `manual-extractions.json` | `d7718eb13041623d7ec07a49c3f3530687fa27747c8302514bef41e523034ec8` |
| `src/okHttpUtils.ts` | `f24c111526460c6d0aea366184db75a24da4a187a6a28f9d70960edc5d1c45fc` |
| `src/replay.ts` | `152a0b6fdc212e1439862edc3193fb3cff8289969ffac4570f36f72864d933b7` |
| `stubs/**`（19 文件聚合） | `fb77391f7c359e4973e44d86613aa4015927c93cf745cb4dc003ec9f0cf0df1f` |

## 语义要点（TS 侧必须与原实现一致）

1. `text(encode)` 三级优先级：显式 encode → `content-type` 的 `charset` → `EncodingDetect` 探测（s1/s2/s4）；UTF-8 BOM 在解码前剥掉（s3）。
2. `decompressed()` 只在 `content-type == "application/zip"` 时解压并**返回新 body**，否则返回**同一实例**（s5 `same=false`、s6 `same=true`）。
3. `newCallResponse` 的 retry 语义：每轮**先关闭上一次响应**再发新 call；成功（2xx）立即返回；全失败返回**最后一个**响应而不抛（s14 `firstClosed=1, secondClosed=0, callbacks=2`、s15 `code=503`）。
4. `await()` 把 `onFailure` 转成异常抛出（s16 `message=boom`），`onResponse` 正常 resume。
5. `postForm` 两条路径的 contentType 不同：字符串版是 `application/x-www-form-urlencoded`，map 版带 `; charset=UTF-8`（s10 vs s11）。

## 未验证风险

- okhttp 是**同步 fake**：真实 `enqueue` 的线程模型、连接池、超时、取消（`invokeOnCancellation`→`call.cancel()`）均未覆盖；`CANCELLED` 路径没有场景。
- `decompressed()` 的真实流式 deflate 由 JVM 侧 `ZipInputStream` 证明；TS 侧 `unzip` 是**注入的平台边界**（replay 用最小 stored-zip 解析夹具），不代表 ArkTS `@ohos.zlib` 行为。
- gson 替身只服务 `postMultipart` 的兜底分支（`GSON.toJson(file)` 返回带引号字符串）与 GsonExtensions 的 `registerTypeAdapter` 链，真实反射序列化未覆盖。
- `EncodingDetect` 替身只返回可配置编码名；真实 jsoup/icu4j 探测（含 meta 解析）未覆盖。
- #25 平台模式缺口在本切片再次命中（`androidx.annotation.Keep`，来自 StrResponse），处理方式同前：只打桩、不动上游。
