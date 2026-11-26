# shared stub: gson（com.google.gson）

> **证据边界**：这是给 apk2hap 闭包"能编译 + 行为可比对"用的语义替身，不是 Gson 的完整移植。
> 它证明「调用点在**本替身语义**下可运行且输出确定」，**不等于**与真实 Gson 逐项等价；
> 反射绑定、adapter 工厂、泛型解析等差异见下方矩阵与「不保证项」。

## 文件清单（24 个 Java 文件）

| 包 | 文件 |
|---|---|
| `com.google.gson` | `Gson` `GsonBuilder` `JsonElement` `JsonObject` `JsonArray` `JsonPrimitive` `JsonNull` `JsonParser` `JsonCodec`(包内) `JsonDeserializer` `JsonSerializer` `JsonDeserializationContext` `JsonSerializationContext` `Strictness` `ToNumberPolicy` `SerializedName` `JsonParseException` `JsonSyntaxException` `JsonIOException` |
| `com.google.gson.stream` | `JsonWriter` |
| `com.google.gson.reflect` | `TypeToken` `TypeTokens` |
| `com.google.gson.internal` | `LinkedTreeMap` `LazilyParsedNumber` |

设计：JSON 树 + 递归下降解析器（`JsonCodec`）+ 反射绑定都在纯 Java 里实现，不依赖 Kotlin；
所有序列化按**插入序**输出，数字保留原始词法，因此同一输入两次运行逐字节一致。

## 支持矩阵

| 类 | 支持 | 不支持 / 差异 |
|---|---|---|
| `Gson` | `toJson(src)`、`toJson(src, Type)`、`toJson(JsonElement)`、`toJson(src, Appendable)`、`toJson(src, Type, JsonWriter)`、`fromJson(String\|Reader, Class\|Type)`、`fromJson(JsonElement, ...)`、`newBuilder()`、公共无参构造器 | 无 adapter 工厂链/缓存；泛型只支持 ParameterizedType，不支持 TypeVariable；`fromJson` 到 POJO 要求**无参构造器**（否则抛 `JsonParseException`）；`@JsonAdapter`/`@Expose`/排除策略/字段命名策略未实现 |
| `GsonBuilder` | `registerTypeAdapter(Class\|Type, Object)`（只接受 `JsonSerializer`/`JsonDeserializer`）、`setObjectToNumberStrategy`、`setStrictness`、`setPrettyPrinting`、`disableHtmlEscaping`、`create()`、从已有 `Gson` 复制 | `serializeNulls`、`excludeFields*`、`setFieldNamingPolicy`、`registerTypeAdapterFactory`、`registerTypeHierarchyAdapter`、`setLenient` 未实现 |
| `JsonElement` 家族 | 类型判定、`getAsString/Int/Long/Double/Boolean/Number`、`JsonObject.add/addProperty/get/has/remove/entrySet`、`JsonArray.add/get/size/迭代`、`toString()` 压平序列化（键序 = 插入序）、`getAsJsonObject()` 等返回自身 | `deepCopy()`、`asMap()` 视图、`getAsCharacter` 未实现 |
| `JsonParser` | `parseString`、`parseReader`（默认 `LEGACY_STRICT`） | 未暴露 strictness/number policy 参数的 Gson 2.11 新重载 |
| `stream.JsonWriter` | `beginObject/endObject`、`beginArray/endArray`、`name`、`value(String\|Number\|boolean)`、`nullValue`、`jsonValue`、`setIndent`、`setSerializeNulls`、`setHtmlSafe`、`close/flush` | 未实现 Gson 的 deferredName 完整校验矩阵与 `setLenient`；缩进格式为「对象内 `:` 后一个空格 + 逐层缩进」 |
| `TypeToken` | 匿名子类取泛型实参、`get(Type)`、`get(Class)`、`getParameterized(raw, args...)`、`getType()` | 通配符/类型变量规范化、`isAssignableFrom` 未实现 |
| `JsonDeserializer` / `JsonSerializer` / 两个 Context | Java 接口（平台类型）：Kotlin 侧可写 `Type` 或 `Type?`，与上游 `GsonExtensions.kt` 的三种签名都能编译 | 只在 **Type 精确命中** 时生效，无层级/工厂匹配 |
| `Strictness` | `STRICT`：拒绝 NaN/Infinity、未加引号键、单引号、注释、尾逗号；`LEGACY_STRICT`（默认）：只容忍 NaN/Infinity；`LENIENT`：以上全部接受 | 与真实 Gson `LEGACY_STRICT` 的边界不完全一致（真实版还有若干历史宽容点） |
| `ToNumberPolicy` | `BIG_DECIMAL` / `LAZILY_PARSED_NUMBER`（默认）/ `DOUBLE` / `LONG_OR_DOUBLE`，只作用于 `Object`/`Map` 反序列化 | 不影响 `JsonElement` 树（树里始终是 `LazilyParsedNumber`，与真实 Gson 一致） |
| `internal.LinkedTreeMap` | 插入序 `Map`（get/put/remove/entrySet/keySet/size/clear） | 无自然序模式，无 Gson 的树节点实现 |
| `internal.LazilyParsedNumber` | 保留原始词法，`toString()` 原样返回；`intValue/longValue/doubleValue` 用 `BigDecimal` | 未做溢出/精度边界校验 |

## 如何被 `--manual-extractions` 引用

每个 Java 文件是**一条独立 stub**（`stubs[]` 按文件映射），可整库引用，也可只取用到的文件。
示例（完整版见 `manual-extractions.example.json`，24 条）：

```json
{
  "version": 1,
  "boundarySymbols": ["com.google.gson", "com.google.gson.stream", "com.google.gson.reflect", "com.google.gson.internal"],
  "stubs": [
    {
      "symbol": "com.google.gson",
      "path": "stubs-gson/com/google/gson/Gson.java",
      "stub": "com/google/gson/Gson.java"
    }
  ]
}
```

- `stub` 相对**本 JSON 文件**解析：JSON 放在 `cases/_shared-stubs/gson/` 时，`com/google/gson/Gson.java` 指向同目录真实文件。
- `path` 相对**消费方闭包根**：示例落到 `<closure>/stubs-gson/com/google/gson/Gson.java`；换成 `stubs/` 前缀也可以，只要求不覆盖真实源码。
- 闭包内**不得预置**同名文件：gen-golden 发现 `path` 与 `--src` 已有文件冲突会 `exit 2`（fail-closed）。
- 只用到 `JsonParser` + `JsonObject` 的切片可以只列那几条，但 `Gson`/`GsonBuilder` 依赖 `JsonCodec`，按需一起引用。

## 自测证据

```bash
# 只编本库（--src 指到子目录，不编译兄弟库）
node cli/gen-golden.ts --lang jvm --src cases/_shared-stubs/gson \
  --main cases/_shared-stubs/gson/selftest/Main.kt \
  --out /mnt/d/Project/legado-with-MD3/.refs/b2/_shared-stubs/golden-gson --json
```

| 项 | 实测 |
|---|---|
| javac（仅 gson 目录 24 文件） | exit 0，0 错 |
| gen-golden | exit 0，`stable=true`、`runs=2`（两次 stdout 逐字节一致） |
| golden sha256 | `2b75f6e05ba0b8cb5246934ff35356ceb028c7775d06bd1c4ccac8bd78809e7d` |
| 断言 | 18 项 / 7 场景（解析键序、嵌套、反射绑定、数字四策略可观察、三档严格度、adapter 双向、TypeToken 两种形态、流式 writer + pretty） |
| selftest 文件 sha256 | `ccc183fee18f152700d86a5042bda4c9f3cca7c4334408a534d6b21279425f4f` |

## 不保证项（必须写进消费方 README）

1. 反射绑定依赖 JVM `setAccessible` 与无参构造器，不等于真实 Gson 的 `Unsafe` 路径。
2. `Legacy` 严格度、数字策略与原版存在边界差异，跨版本升级 Gson 的真实行为不在本替身覆盖内。
3. 并发、缓存、`TypeAdapterFactory` 解析顺序、`@JsonAdapter` 均未实现；用到这些的上游文件不能直接套用本库。
