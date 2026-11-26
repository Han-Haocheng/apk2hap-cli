# _shared-stubs：跨切片复用的语义替身库

用途：给"闭包里出现某外部库、但该库语义体量 ≥ 被测主体"的切片提供**语义等价**替身，避免各切片重复造桩、也避免"透传字符串"式自证（见 `harmony/docs/s-tier-slice-loop.md` 3c/3d 闸）。

| 子目录 | 内容 | 自测 | 归属（写域） |
|---|---|---|---|
| `gson/` | 24 个 Java 源：Gson/GsonBuilder/JsonElement 家族/JsonParser/JsonWriter/TypeToken/Deserializer/Strictness/ToNumberPolicy/LinkedTreeMap | 18 断言 / 7 场景，sha `2b75f6e05ba0…` | gson 域代理 |
| `okhttp/` | 10 个：Request/Response/Builder/Body/MediaType/Headers/Protocol/Call(fake) | 5/5，sha `902ea52ab548…` | gson 域代理 |
| `hutool/` | `cn.hutool.core.codec.Base64`（宽容填充、URL-safe） | 4/4，sha `cac8ba08239e…` | gson 域代理 |
| `coroutines/` | 虚拟时钟 Scheduler、Mutex、Flow 最小集 | 10 场景，跨进程 sha 一致 `4cc15efa…` | coroutines 域代理 |
| `room/` | 注解声明 + 内存表 + 事务快照回滚（`@Query` 不解析） | 同上 | coroutines 域代理 |

## 使用规则（硬性）

1. **禁止** `--src cases/_shared-stubs` 整目录编译——会吃掉并行代理的半成品（实测 `gson/JsonCodec.java` 注释里的 `\u` 触发"非法的 Unicode 转义"）。
2. 在 `manual-extractions.json` 里**按文件**引用：`"stub": "../../../_shared-stubs/gson/Gson.java"`（`stub` 相对 JSON，`path` 相对闭包根）；闭包内不得预置这些文件，否则 `gen-golden` exit 2。
3. gson 内部有跨文件引用（`Gson`↔`JsonCodec`↔`JsonObject`），消费方要**成组**引用；`okhttp.url()` 返回 `String`，依赖 `HttpUrl` 语义的切片需另做 adapter。
4. 写域：一个代理只写自己负责的子目录；**根 README 由 Lead 收口**。

## 现状与边界

- **目前没有任何 case 接入**（全仓 `manual-extractions.json` 无引用），行为只在各自 selftest 自证；
- 自测 golden 均 `stable=true runs=2` 且重跑 sha 不变；
- 不保证项（各库 README 有逐条）：gson 反射绑定仅覆盖标注 `@SerializedName` 的字段；okhttp 无真实网络/连接池/取消传播；room 的 `@Query` 字符串完全不解析（**不能用它证明 SQL 方言兼容**）；coroutines 取消是注入式、无抢占。
