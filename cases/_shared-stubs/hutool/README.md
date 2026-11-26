# shared stub: hutool Base64（cn.hutool.core.codec.Base64）

> **证据边界**：只复刻 `Base64.decode` 的**宽容解码**语义（缺填充）与 URL-safe 可选开关，
> 用于 `help/crypto/CryptoUtils.kt` 这类"解码入口"。编码路径与流式 API 不在证据范围。

## 文件清单（1 个 Java 文件）

`cn/hutool/core/codec/Base64.java` —— 纯静态工具类，无依赖。

## 支持矩阵

| API | 支持 | 说明 |
|---|---|---|
| `decode(CharSequence)` | 是 | 等价 `decode(text, true)`；null → 空数组 |
| `decode(String)` | 是 | 缺省接受 URL-safe 字符 |
| `decode(String, boolean acceptUrlSafe)` | 是 | `false` 时 `-`/`_` 视为非法字符 |
| `encode(CharSequence)` | 是 | UTF-8 字节后编码 |
| `encode(byte[])` | 是 | 空/null → `""` |
| 宽容填充 | 是 | 长度 %4 == 2/3 自动补足；%4 == 1 抛 `IllegalArgumentException("Invalid base64 length") ` |
| 空白容忍 | 是 | 解码前忽略所有空白字符（含换行） |
| 非法字符 | 是 | 抛 `IllegalArgumentException("Illegal base64 character: X")` |
| 填充中出现数据 | 是 | `=` 之后再有数据字符 → `IllegalArgumentException` |
| MIME 分行 / `Base64Encoder`/`Base64Decoder` 流式 | **不支持** | 用到这些的上游文件不能直接套用 |
| 严格模式 / 强制 URL-safe 模式 | **不支持** | 只有「是否接受 URL-safe」这一开关 |

上游调用点：`app/src/main/java/io/legado/app/help/crypto/CryptoUtils.kt` 的 base64 **解码**统一走
`cn.hutool.core.codec.Base64.decode`（见仓库 AGENTS.md「重要项目约束」），因此宽容填充是必须保留的行为。

## 如何被 `--manual-extractions` 引用

```json
{
  "version": 1,
  "boundarySymbols": ["cn.hutool.core.codec"],
  "stubs": [
    {
      "symbol": "cn.hutool.core.codec",
      "path": "stubs-hutool/cn/hutool/core/codec/Base64.java",
      "stub": "cn/hutool/core/codec/Base64.java"
    }
  ]
}
```

`stub` 相对 JSON 文件（完整版见 `manual-extractions.example.json`），`path` 相对消费方闭包根；
闭包内不得预置同名文件（冲突 → gen-golden exit 2）。

## 自测证据

```bash
node cli/gen-golden.ts --lang jvm --src cases/_shared-stubs/hutool \
  --main cases/_shared-stubs/hutool/selftest/Main.kt \
  --out /mnt/d/Project/legado-with-MD3/.refs/b2/_shared-stubs/golden-hutool --json
```

| 项 | 实测 |
|---|---|
| javac（仅 hutool 目录 1 文件） | exit 0，0 错 |
| gen-golden | exit 0，`stable=true`、`runs=2` |
| golden sha256 | `cac8ba08239ed389d44f8d09021307fc3d89d4f80de20440a6fe28325b129556` |
| 断言 | 4 项 / 4 场景（缺填充解码、标准解码+编码往返、URL-safe 解码后规范化编码、长度/字符非法） |
| selftest 文件 sha256 | `d9222894cf1e4a266fb4f3d4a52939d522c89f17fc53dc86134a67a1dbcb1eb1` |

## 不保证项

1. 编码输出与 hutool 的 `Base64.encode` 逐字节一致仅覆盖标准表与 UTF-8（无 MIME 分行）。
2. `illegal character` 的异常消息文本是本替身自定义，不是 hutool 原文；只保证异常类型。
3. 三个共享库互不依赖，因此各自单独编译；**不要把 `--src` 指到 `cases/_shared-stubs/` 父目录**（会连带编译其它库）。
