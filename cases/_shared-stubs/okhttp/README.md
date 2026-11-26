# shared stub: okhttp3

> **证据边界**：只提供**结构构造 + 可注入的假执行**，不做真实网络。
> 它证明「调用点在假响应下走到预期分支」，**不等于**与真实 OkHttp 的 socket/TLS/超时/重定向语义等价。

## 文件清单（10 个 Java 文件）

| 文件 | 作用 |
|---|---|
| `OkHttpClient` | `newCall(Request)`；`Builder` 的超时/重定向开关只记录不生效 |
| `Request` / `Request.Builder` | url/method/get/post/put/patch/delete/header/addHeader/removeHeader/body/tag |
| `Response` / `Response.Builder` | code/message/protocol/header/addHeader/headers/body/request/isSuccessful/newBuilder |
| `ResponseBody` | `create(MediaType, String\|byte[])`、string/bytes/contentLength/contentType/close |
| `RequestBody` | `create(MediaType, String\|byte[])`、contentType/contentLength/bytes/writeTo |
| `MediaType` | `get`/`parse`（type/subtype + charset），toString 归一化 |
| `Headers` / `Headers.Builder` | `of(String...)`、大小写不敏感 get/values、names、size/name/value、toMultimap、newBuilder |
| `Protocol` | HTTP_1_0 / HTTP_1_1 / SPDY_3 / HTTP_2 / QUIC / H2_PRIOR_KNOWLEDGE（toString 为 `http/1.1`、`h2` 等） |
| `Call` | `execute()`、`cancel()`（取消后 execute 抛 `IOException("Canceled")`）、isCanceled/isExecuted |
| `FakeNetwork` | `script(Response)` 预置响应队列、`reset()`、`pending()`、`requests()`；队列空时 execute 抛 `IOException` |

## 支持矩阵

| 能力 | 支持 | 不支持 / 差异 |
|---|---|---|
| 同步执行 | `client.newCall(request).execute()` 从 `FakeNetwork` 取一条脚本响应，并把原 request 回填到响应 | 无真实连接；未预置脚本时**显式抛错**（不做静默空响应） |
| 请求构造 | `Request.Builder` 全量常用方法；`url()` 返回 `String` | 无 `HttpUrl` 类型（上游若调 `request.url.host` 之类需改）；`CacheControl`、表单 body 未实现 |
| 响应构造 | `Response.Builder` 全量常用方法；`isSuccessful()` 按 200–299 | `cacheResponse`/`networkResponse`/`priorResponse`/`handshake`/时间戳未实现 |
| 取消 | `cancel()` 后 `execute()` 抛 `IOException`；`isCanceled()` 可观察 | 不打断已完成的调用；无 `enqueue` 回调 |
| 异步 | 不支持 | `enqueue(Callback)` 未提供（调用即编译失败，而不是静默退化为同步） |
| 头 | 大小写不敏感 `get`、重复头 `values`、`toMultimap` | 无 HTTP/2 伪头校验、无 `addLenient` |
| 媒体类型 | `parse`（失败返回 null）、`get`（失败抛 IllegalArgumentException）、charset 参数 | 无 quoted-string 参数、无 `parameter()` 通用取值 |
| Body | 内存字节，`string()` 可重复调用 | 无 `source()`/`byteStream()`、无 gzip 透明解压、无 `charStream` |

上游调用点（用于判断替换面）：`help/http/OkHttpUtils.kt`（13 处）、`help/http/ObsoleteUrlFactory.kt`（14 处）、
`help/http/HttpHelper.kt`（9 处）、`help/http/StrResponse.kt`（6 处）、`lib/cronet/*` 与 `lib/webdav/WebDav.kt`；
两条被拦切片 `save-marking-usecase`、`ai-image-repository` 的闭包只用到 `OkHttpClient/Request/Response/ResponseBody/MediaType`。

## 如何被 `--manual-extractions` 引用

示例（完整版见 `manual-extractions.example.json`，10 条）：

```json
{
  "version": 1,
  "boundarySymbols": ["okhttp3"],
  "stubs": [
    {
      "symbol": "okhttp3",
      "path": "stubs-okhttp/okhttp3/Response.java",
      "stub": "okhttp3/Response.java"
    }
  ]
}
```

`stub` 相对 JSON 文件、`path` 相对消费方闭包根；闭包内不得预置同名文件（冲突 → gen-golden exit 2）。
`Response` 用到 `Headers`/`Protocol`/`ResponseBody`，`Request` 用到 `Headers`/`RequestBody`，
所以引用时按闭包实际 import 取整组，不要只挑单个文件。

## 自测证据

```bash
node cli/gen-golden.ts --lang jvm --src cases/_shared-stubs/okhttp \
  --main cases/_shared-stubs/okhttp/selftest/Main.kt \
  --out /mnt/d/Project/legado-with-MD3/.refs/b2/_shared-stubs/golden-okhttp --json
```

| 项 | 实测 |
|---|---|
| javac（仅 okhttp 目录 10 文件） | exit 0，0 错 |
| gen-golden | exit 0，`stable=true`、`runs=2` |
| golden sha256 | `902ea52ab5486d417228c945f4cc4240447d281449fb8408f13e28696d07e617` |
| 断言 | 5 项 / 5 场景（请求构造、响应构造、脚本执行+request 回填、cancel 可观察、空队列显式失败） |
| selftest 文件 sha256 | `f529c664ada1bd7a1e8f21d8763286c4a7b35f683c95eae421b5f497c5f28e27` |

## 不保证项

1. 真实网络行为（TLS、连接池、重定向、超时、压缩）完全不覆盖。
2. `url()` 返回 `String` 而非 `HttpUrl`——依赖 `HttpUrl` 字段语义的上游代码不能直接套用。
3. 异步 API 缺失，凡是用 `enqueue` 的调用点不会被静默"成功"，会编译失败，需要显式改用同步路径或另建 adapter。
