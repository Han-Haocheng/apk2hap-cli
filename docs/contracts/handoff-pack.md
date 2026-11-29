# 交接包契约：handoff-pack

契约版本: 2

> 2026-11-21（Lead 裁决 R4/R9/C4：示例按 stack-verdict 对象形态重写；`blocked` 与 verdict.blockers 对齐；包升 schema 2，`limits` 原文数组从散文要求改为字段要求）。依据：out/verify/report.md §6 与路线判据 §1。本包尚无真实消费方（见 §5）。

## 1. 契约目的

1. **防止 limits 丢失。** 外部 Agent/工具链只拿到 route id 就开工，会把「逻辑可复用」当成「UI 可复用」；kmp 的 CMP target 与 arkweb 的 Rust 核心都是这类坑（report.md:25、:54c）。
2. **防止没有前置条件就执行。** preconditions 未落盘时，环境不满足会被当成「工具坏了」，而不是「条件没到」。
3. **防止「没覆盖」被静默忽略。** notCovered 必须显式，不能靠执行者自己意识到。
4. **防止文件与 stdout 不一致。** Agent 消费 stdout、审计消费文件；两者对 limits 必须逐字一致。

## 2. 结构定义

### 2.1 文件与输出协议

- 文件：`<out>/handoff.json`，UTF-8、LF、单文件。
- 退出码必须为 **5** 时才允许产出本包；0/2/6/1 都不产包（6 是终局，只给原因与阻塞项，不给交接包）。
- stdout 必须包含（顺序固定）：
  1. `handoff-pack: <绝对路径>`
  2. `route: <routeId>`
  3. 每个 limit 一行：`limits: <text 原文>`
- stdout 之外还允许人读摘要，但摘要不得替代上述三行。
- 路径双口径（E3）：JSON 里的 `verdict.handoffPack.path` 是**相对 cwd** 路径；本包 stdout 的 `handoff-pack:` 行是**绝对路径**。两者并存是有意的：机器读 JSON 要可迁移，人看 stdout 要能直接复制。

### 2.2 字段

| 字段 | 类型 | 必填 | 语义 |
|---|---|---|---|
| `schemaVersion` | string | 是 | 固定 `"handoff-pack/2"` |
| `route` | object | 是 | `{id, title}`，id 必须命中 migration-route.md |
| `input` | object | 是 | `{kind, root, contentHash}`，指向 stack-input 产物 |
| `verdict` | object | 是 | `{projectRoute, moduleRoutes, residual}` 的摘要，不是副本；confidence 在 projectRoute 内 |
| `preconditions` | array | 是（≥1） | `{id, check, passCriteria, blocking?}`；`blocking` 为**可选** boolean，来自注册表 `preconditions[].blocking`，表示该前置不满足是否阻断整条路线；未给时不写该键（缺省合法）。未满足不得进入 steps |
| `steps` | array | 是（≥1） | `{order, title, successCriteria, failureAction?}`；order 从 1 连续 |
| `limits` | array | 是（**非空**） | `{id, text}`；text 单行、原样打印；调用方另从 `verdict.handoffPack.limits`（string[]）取原文，两者必须逐条一致（C4） |
| `docs` | array | 是（可空） | `{title, url?, evidenceLevel, lastVerified}`；url 可缺，但 evidenceLevel=self 时必填 `ref` |
| `notCovered` | array | 是 | `{id, text}`；evidenceLevel=self 的路线必须 ≥1 条 |
| `blocked` | array | 是 | `{module, reason}`；因存在 external 而出包、但另有模块被判 cannot-recover 时逐条列出；无则 `[]`；必须与本工具 verdict.blockers 的模块集合一致（R9） |

### 2.3 完整示例（结构示例，项目/数值为合成）

```json
{
  "schemaVersion": "handoff-pack/2",
  "route": { "id": "recompile-flutter", "title": "Flutter 重新编译" },
  "input": { "kind": "source-tree", "root": "/path/to/project", "contentHash": "sha256:…" },
  "verdict": {
    "projectRoute": { "route": "recompile-flutter", "confidence": "high", "ambiguous": { "candidates": [] }, "requiresHuman": false },
    "moduleRoutes": [
      { "module": ".", "route": "recompile-flutter", "confidence": "high" }
    ],
    "residual": { "modules": [], "members": [], "reason": "本次无转写白名单（全部由外部链路执行）" }
  },
  "preconditions": [
    { "id": "pubspec", "check": "根 pubspec.yaml 含 sdk: flutter", "passCriteria": "存在且可解析" },
    { "id": "flutter-toolchain", "check": "外部链路具备 Flutter 构建工具链", "passCriteria": "版本自检通过" }
  ],
  "steps": [
    { "order": 1, "title": "还原 Flutter 工程", "successCriteria": "pubspec 依赖可解析", "failureAction": "停并回写原因" },
    { "order": 2, "title": "构建 HarmonyOS 目标", "successCriteria": "产物可安装", "failureAction": "停并回写原因" }
  ],
  "limits": [
    { "id": "fixture-only", "text": "本路线只在合成夹具与指纹上验证，真实产物未验证（report.md:54a）。" },
    { "id": "no-source-mix", "text": "不得把 Android 原生源码与本路线产物混编。" }
  ],
  "docs": [
    { "title": "Flutter 判据与夹具", "url": "out/verify/report.md", "evidenceLevel": "self", "lastVerified": "2026-11-21" }
  ],
  "notCovered": [
    { "id": "real-apk", "text": "无真实 Flutter APK；libflutter.so 指纹只证明栈，不证明可重编。" }
  ],
  "blocked": []
}
```

### 2.4 limits 的「原样打印」要求

1. `text` 是单行字符串，不得含 `\n` 或制表符；含换行即 schema 失败。
2. 打印格式固定为 `limits: ` 加 text，字节级不得改大小写、标点、空格、省略号；不得换行折行；不得翻译。
3. 不得截断：即使 limits 有 20 条也全部打印，不许只打前 N 条。
4. 不得合并成摘要句；一条 limit 一行。
5. Agent 侧义务：**在开始执行 steps 之前必须完整读过全部 limits**；执行记录里要能看到 limits 原文，不能只写「已了解限制」。
6. JSON 调用方：`verdict.handoffPack.limits` 是必填 `string[]`（非空），内容与本包 `limits[].text` 逐条一致——这是字段要求，不是散文建议（C4）。stdout 被重定向或经管道传递时，三类行仍必须存在。

### 2.5 docs 与 notCovered 语义

- `docs` 是**给执行者看的入口**（上游文档、判据、报告），不是证据堆；evidenceLevel 必须与 migration-route.md 的条目一致。
- `notCovered` 是**明确不承诺**的部分：无真实样本、无一手证据、未验证的生态目标，都必须写进去（例：report.md:54a/b/c）。
- 二者都不允许用「详见报告」代替具体条目。
- **文案来源限制**：`docs` 由注册表 `evidence[]` 合成、`notCovered` 由 `unverified[]` 合成；措辞来自数据条目，不是作者手写。改注册表就会改包内文案，不要手改包内文字。

## 3. 不变约束

1. 键名固定；删除/改名/改 `limits` 语义必须升 major。
2. `limits` 非空；每一条都必须在 stdout 逐字出现。删一条 limit 属于语义变更，必须升 major。
3. 退出码 5 与包存在是双向关系：无包不得出 5，出 5 必有包。
4. 退出码 6（cannot-recover）永不产包；5 与 6 并存时取 5，包内必须用 `blocked` 列出不可迁移模块（Lead 裁决 #1/#3）。
5. `preconditions[].blocking` 语义由 migration-route.md 决定；本包只列，不得把 blocking 条件降级为「建议」。
6. 不得为了「包好看」删除 `notCovered`；self 级别路线至少保留 1 条。
7. `handoffPack.limits` 必填非空，且与本包 `limits[].text` 逐条一致；缺一即契约失败（C4）。
8. 版本规则：改字段语义、改打印协议 ⇒ major；新增可选字段 ⇒ minor。
## 4. 校验方式

1. schema：`handoff-pack/2`、`limits.length >= 1`、`steps` order 从 1 连续、`preconditions.length >= 1`。
2. limits 单行：`jq -e "[.limits[].text | test("[\n\t]")] | any | not" handoff.json`。
3. stdout 逐字：对每条 limit，`grep -Fx "limits: <text>"` 必须恰好命中 1 次；命中 0 或 >1 均失败。
4. 包与码联检：退出码 5 ⇔ 文件存在；退出码 0/2/1 ⇔ 文件不存在（上一次残留必须先清理）。
5. docs：`evidenceLevel` 属于四值；self 条目必须有 `ref` 指向仓库内产物。
6. notCovered：`evidenceLevel=self` 的包至少 1 条，且 text 非空。
7. 回归夹具：外部路线输入 → 5 + 包 + limits 行数一致；人为删 1 条 limit 打印 → 校验脚本必须报错。
8. blocked 与 6 的关系：存在 cannot-recover 模块且出 5 时，`blocked` 非空且每条 module 命中 moduleRoutes；出 6 时磁盘上不得有 handoff.json。
9. verdict 摘要形态：`projectRoute` 必须是对象（含 route/confidence/ambiguous/requiresHuman）、`moduleRoutes` 非空、`residual.reason` 非空；字符串形态一律失败（R4）。
10. `handoffPack.limits` 与包 `limits[].text` 逐条比对：长度相等且每项完全相同；缺字段或空数组即失败（C4）。
11. `preconditions[].blocking` 若出现必须是 boolean；缺省合法，不得写成 `null` 或字符串（F1）。

## 5. 已知未覆盖

1. **没有真实消费方**：仓库内尚无脚本读取 handoff.json；exit 5 目前只是契约，未接任何外部工具链。
2. `steps` 是要求，不是验证过的命令序列；真实命令依赖外部生态，无法在本仓库证明（report.md:54）。
3. `docs[].url` 的可达性未校验；本契约只要求存在，不要求在线。
4. 包大小 / 截断策略未定义；大项目可能超出单文件舒适区。
5. **多模块交接已定**：一个包覆盖所有 external 模块（Lead 裁决 #3）；不可迁移模块进 `blocked`，不按模块分包。
6. 「原样」在跨平台换行/编码上未定义；本契约假定 UTF-8 + LF。
7. 未定义幂等性与签名：同一输入重复产包是否要求逐字节一致，暂未要求。
8. `docs`/`notCovered` 的文案由 `evidence[]`/`unverified[]` 合成，尚未校验「数据条目 → 包内文字」的转写是否无损。

## 变更记录

| 契约版本 | 日期 | 变更 | 升版 |
|---|---|---|---|
| 1 | 2026-11-21 | 初版：preconditions/steps/limits/docs/notCovered；limits 原样打印 | — |
| 2 | 2026-11-21 | `limits` 原文数组字段化（C4）；`blocked` 与 verdict.blockers 对齐（R9） | 是（字段要求变更，升 2） |
| 2（v2.1） | 2026-11-21 | `preconditions[]` 增加可选 `blocking: boolean`（来自注册表；缺省不写该键）（F1） | 否（可选字段，向后兼容） |
