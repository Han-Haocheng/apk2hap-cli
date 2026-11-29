# 路线注册表契约：migration-route

契约版本: 3

> 2026-11-21（Lead 裁决 R1/R2/R6/R7/R8/E1/E4/F2/H1：kind 与栈解耦、cannot-recover 判据、6 收窄、补 schemaVersion、数字来源、preconditions `passCriteria`、`--routes` 运行时说明；新增 `recompile-cordova`/`recompile-ionic` 两条 hybrid 路线，id 集合 8→10）。注册表 schemaVersion: `migration-route/3`（所有条目共享，缺省即失败）。依据：out/verify/report.md §1、§2、§6；apk2hap-cli/docs/migration-routes.md §4/§8。

## 1. 契约目的

1. **防止凭印象加路线。** 每条路线必须有可机械判定的 detect 条件（report.md:8：「每条都可机械判定，无模型判断」），而不是「看到 Compose 就觉得能复用」。
2. **防止 limits 空缺。** 没有 limits 的路线等于承诺「无副作用复用」；kmp 的两级拆分正是被一条未核实的 limits 逼出来的（CMP 的 HarmonyOS target 无一手指证，report.md:54c）。
3. **防止证据等级冒充。** 合成夹具的通过不能写成 official；4 个 APK 夹具是占位字节（report.md:49），不能当成真实产物证据。
4. **防止路线 id 漂移。** id 是判定输出、退出码与交接包之间的连接键；改名会让历史 verdict 无法解释。

## 2. 结构定义

### 2.1 条目字段

| 字段 | 类型 | 必填 | 语义 |
|---|---|---|---|
| `id` | string（小写连字符） | 是 | 全局唯一，v1 固定 10 个 |
| `title` | string | 是 | 人读名称，不参与判定 |
| `detect.source` | array | 是 | `{id, check, evidenceRefs[]}`；源码形态判据 |
| `detect.apk` | array | 是 | 同上，但只允许用 zip 条目名；不可判时为 `[]` |
| `detect.apkUnavailableReason` | string | `apk=[]` 时必填 | 为什么 APK 侧不可判 |
| `preconditions` | array | 是（≥1） | `{id, check, passCriteria, blocking}`；`passCriteria` 必填，说明「怎样算满足」，与 handoff-pack 的 `preconditions[].passCriteria` 字段对齐（E1）；blocking=true 表示未满足就不得执行 |
| `handoff` | object | 是 | `{kind: "internal"\|"external"\|"none", exitCode: 0\|5\|6, packSchema?, steps[]}`；none 仅用于 cannot-recover（终局） |
| `verify` | string[] | 是（≥1） | 这条路线「算成功」的判定方式（命令或产物）；缺它即 schema 失败 |
| `unverified` | string[] | 是（可空） | 明确未验证的事项；空数组 = 无已知未验证项，**键不允许缺省** |
| `selectable` | boolean | 是 | false = 已登记但证据不足，不得自动裁决（见 §2.5） |
| `limits` | array | 是（**非空**） | `{id, text}`；必须能原样打印给 Agent，见 handoff-pack.md |
| `evidenceLevel` | enum | 是 | `official` / `ecosystem` / `community` / `self` |
| `verificationDepth` | enum | evidenceLevel≠self 时必填 | `entry-level`（只到条目/搜索摘要）/ `full-read`（读过原文）/ `reproduced`（本地复现）/ `repo-read`（仅 evidenceLevel=self 使用，表示读过仓库源码但未跑工具链） |
| `lastVerified` | date `YYYY-MM-DD` | 是 | 最后一次实测该路线的日期；不得填未来 |
| `evidence` | string[] | 是（≥1） | 可复算引用（file:line 或 report 章节） |
| `notes` | string | 否 | 自由说明，不得承载结论 |

evidenceLevel 定义：`official` = 厂商一手文档或官方 target 声明；`ecosystem` = 生态内可复现的第三方实践；`community` = 社区案例/讨论；`self` = 仅本仓库实测（含合成夹具）。当前 10 条中 `source-translate` 与 `cannot-recover` 为 self，其余为 ecosystem / official（条目级证据，未直连）。

detect 注：判据是「证据收集」，不是「分数门槛」。门槛与歧义处理在 docs/contracts/stack-verdict.md §2.3；本表只定义收集什么。

### 2.2 全量注册表（v1，10 条）

| id | title | detect.source 摘要 | detect.apk 摘要 | evidenceLevel / depth | selectable | lastVerified |
|---|---|---|---|---|---|---|
| `source-translate` | Android 源码级转写（本工具执行） | 模块 build 含 Android application 插件且 `apk2hap-cli/src/main/AndroidManifest.xml` 存在；加权看平台 import 数（report.md:11） | 不可判：dex 内平台代码不可见，只能靠 cannot-recover 兜底（report.md:11） | self / repo-read | true | 2026-11-21 |
| `kmp-logic-reuse` | KMP 逻辑层复用（UI 不承诺） | 自有模块含 `kotlin("multiplatform")` 且 `apk2hap-cli/src/commonMain` 存在，且模块在 include 闭包内（report.md:12、:38） | 不可判：KMP 元数据不在 APK 内（report.md:12） | ecosystem / entry-level | true | 2026-11-21 |
| `kmp-cmp-reuse` | KMP + Compose Multiplatform（逻辑 + UI） | 同上，另加 `org.jetbrains.compose` 依赖（加分项，非门槛）（report.md:12） | 不可判：同 kmp-logic-reuse | ecosystem / entry-level | **false** | 2026-11-21 |
| `recompile-flutter` | Flutter 重新编译 | 根 `pubspec.yaml` 含 `sdk: flutter` 依赖（report.md:13） | `lib/**/libflutter.so`（flutter.apk 实测命中） | ecosystem / entry-level | true | 2026-11-21 |
| `recompile-rn` | React Native 重新编译 | `package.json` 依赖 `react-native` / `expo` / `@react-native-*`（report.md:14） | `assets/index.android.bundle` + `libhermes` / `libreactnativejni.so`（rn.apk 命中） | ecosystem / entry-level | true | 2026-11-21 |
| `recompile-cordova` | Cordova 工程重编译 | 根 `config.xml` + `package.json` 依赖 `cordova`/`cordova-android`，或 `www/` + `platforms/android` | `assets/www/**` 含 `cordova.js`；dex 含 `android/webkit/WebView` | ecosystem / entry-level | true | 2026-11-21 |
| `recompile-ionic` | Ionic / Capacitor 工程重编译 | `package.json` 依赖 `@ionic/*` 或 `@capacitor/core`，或 `capacitor.config.*` 存在 | `assets/public/**`（Capacitor）或 `assets/www/**`（Cordova 兼容） | ecosystem / entry-level | true | 2026-11-21 |
| `electron-desktop` | Electron 桌面壳迁移 | `package.json` 依赖 `electron` 或存在 `electron-builder.yml`（report.md:15） | 无 APK 形态；桌面产物需先解 asar 才能再判（report.md:15） | ecosystem / entry-level | true | 2026-11-21 |
| `arkweb-host` | ArkWeb 承载 web 资产 | index.html + vite/webpack 且无 electron/tauri；或 `@tauri-apps/api` / `src-tauri`；或 capacitor/cordova / `assets/www`（report.md:16） | `assets/www` 存在（hybrid.apk 2 分，report.md:16） | official / entry-level | true | 2026-11-21 |
| `cannot-recover` | kind≠unknown 且无任何路线可匹配 | kind≠unknown 且无任何路线可匹配（例如 APK 指纹只指向不可还原框架）（report.md:17） | APK 指纹不指向任何可执行路线（plain.apk 3 分，report.md:17） | self / repo-read | true | 2026-11-21（handoff none；整体 6 仅当无任何可执行部分） |

等级与深度取自 apk2hap-cli/docs/migration-routes.md §4/§8（Lead 提供的条目级证据：gitcode / gitee / npm / 华为文档，**未直连**）；本契约只登记，不擅自升降级。source-translate 与 cannot-recover 仍是 self（仓库内实测）。

**两条 hybrid 路线（Cordova / Ionic）的共同点与已知限制**：均为 WebView 托管 + 源码与 Har 模块内嵌 + 原生桥 + **必须重编译**。Cordova 侧 82 个仓库（77 个插件）、Ionic 侧 50 个仓库（44 个插件）均需**手工集成 openssl**；Cordova CLI 没有 `build`/`run`，Ionic `buildapp` 仅 Windows 可用。以上均为条目级证据（entry-level），无真机与工具链实测。

### 2.3 条目完整示例（`kmp-cmp-reuse`）

```json
{
  "id": "kmp-cmp-reuse",
  "title": "KMP + Compose Multiplatform：逻辑与 UI 都复用",
  "selectable": false,
  "verify": [
    "CMP 的 HarmonyOS target 构建记录（能编出 OHOS 产物）",
    "commonMain 逻辑被 Harmony 侧调用成功的证据"
  ],
  "unverified": [
    "CMP HarmonyOS target 是否存在/可用（report.md:54c）",
    "真实 KMP+CMP 工程的 commonMain 可复用比例（report.md:54b）"
  ],
  "detect": {
    "source": [
      { "id": "kmp-plugin", "check": "自有模块 build 含 kotlin(\"multiplatform\") 或 org.jetbrains.kotlin.multiplatform", "evidenceRefs": ["out/verify/report.md:12"] },
      { "id": "commonMain-exists", "check": "该模块 src/commonMain 存在", "evidenceRefs": ["out/verify/report.md:12"] },
      { "id": "compose-mp-dep", "check": "该模块依赖 org.jetbrains.compose（加分，非门槛）", "evidenceRefs": ["out/verify/report.md:12"] }
    ],
    "apk": [],
    "apkUnavailableReason": "KMP 元数据不在 APK 内，APK 形态不可判（out/verify/report.md:12）"
  },
  "preconditions": [
    { "id": "include-reachable", "check": "模块在 settings include 闭包内（作用域规则见 stack-input.md）", "passCriteria": "该模块出现在 settings include，且目录存在", "blocking": true },
    { "id": "cmp-harmony-target", "check": "CMP 存在可用的 HarmonyOS target（尚未核实，report.md:54c）", "passCriteria": "有一手构建记录能编出 OHOS target", "blocking": true }
  ],
  "handoff": {
    "kind": "external",
    "exitCode": 5,
    "packSchema": "handoff-pack/2",
    "steps": [
      { "order": 1, "title": "核实 CMP 的 HarmonyOS target 现状", "successCriteria": "有可引用的官方/生态证据；否则退回 kmp-logic-reuse" },
      { "order": 2, "title": "构建 commonMain 逻辑（不含 UI）", "successCriteria": "逻辑层可编译并可被 Harmony 侧调用" },
      { "order": 3, "title": "按 limits 决定 UI 是否复用", "successCriteria": "UI 复用必须有 target 证据；否则只交逻辑层" }
    ]
  },
  "limits": [
    { "id": "no-ui-claim", "text": "CMP 的 HarmonyOS target 尚无一手证据；不得承诺 UI 复用，最多交付逻辑层。" },
    { "id": "fallback", "text": "若 target 不可用，本路线退化为 kmp-logic-reuse（report.md:54c）。" },
    { "id": "ratio-unknown", "text": "commonMain 可复用比例未量化；只按存在性判定，不承诺行数占比（report.md:54b）。" }
  ],
  "evidenceLevel": "ecosystem",
  "verificationDepth": "entry-level",
  "lastVerified": "2026-11-21",
  "evidence": ["https://gitcode.com/CPF-KMP-CMP", "out/verify/report.md:12", "out/verify/report.md:27", "out/verify/report.md:54"],
  "notes": "合成夹具 kmp_cmp_src 命中 4 分；真实 KMP+CMP 工程未测。"
}
```

### 2.4 handoff 与退出码的绑定

| handoff.kind | exitCode | 含义 |
|---|---|---|
| `internal` | 0 | 本工具执行转写/移植 |
| `external` | 5 | 外部工具链执行；必须同时产出 handoff-pack/2（含 `limits` 原文与 `blocked`） |
| `none` | 6 | 已判定但不可迁移（terminal）；**仅当整体无任何可执行部分**时总码才为 6（部分可做 → 0 + blockers）；不给交接包，只给原因与阻塞项；必须 requiresHuman=true（R6/R10） |

绑定是双向的：docs/contracts/gate-exit-codes.md 的 0/5/6 语义由本表决定；internal 返回 0、external 返回 5、none 返回 6，不允许互换。

### 2.5 selectable：证据不足的路线（Lead 裁决 #8）

- `selectable: false` 表示：路线已登记，但当前证据不足以让判定器自动裁决。它不是「不可用」，是「不能自动选中」。
- 判定器义务：当某个 `selectable=false` 的路线进入候选时，该层必须 `route=null`、`requiresHuman=true`，并在 `ambiguous.candidates` 里同时列出它与默认可裁决候选；不得静默跳过它、也不得直接选它。
- 与 `preconditions[].blocking` 的区别：blocking 假定「未来某条件满足就能执行」，selectable=false 承认「现在还不能判」；两者不能互相替代。
- `kmp-cmp-reuse` 当前为 `false`，解除条件：拿到一手构建记录（能编出 OHOS target），写进 `evidence`，`verificationDepth` 至少 `full-read`，并更新 `lastVerified`。
- 其余 9 条当前为 `true`；`selectable` 只表示「证据够不够自动裁决」，不表示证据等级是 official/ecosystem。

### 2.6 运行时注册表选择（--routes，E4）

- `--routes <path>` 允许指定替代注册表（用于验证与实验）；除结构校验与契约绑定校验（id 集合、handoff.exitCode、limits 非空、verify 非空、passCriteria 非空等）外，不做语义校验。
- 缺省必须读仓库内 `apk2hap-cli/rules/migration-routes.json`；文件缺失时 exit 1（`E_ROUTES_REGISTRY`），不得静默回退到内置表或空表。
- 替代注册表同样受本契约约束：缺字段、错绑定按结构校验失败处理（exit 1），不是 exit 2。

## 3. 不变约束

1. **id 集合在 v1 固定为上述 10 个。** 新增、删除、改名都必须升 major（下一版 `migration-route/4`）并同步 docs/contracts/gate-exit-codes.md 的 0/5/6 归属。
2. **limits 永远非空**，且单条 text 是单行、可原样打印；删除某条 limit 属于语义变更，必须升 major。
3. `detect` 的每条 check 必须机械可判；禁止写入「看起来像 KMP」这类需要模型判断的描述（report.md:8）。
4. `evidenceLevel` 为 official/ecosystem/community 时，必须同时给 `verificationDepth`、外部 URL 与 `lastVerified`；entry-level 证据不得描述为「已验证可用」。self 的 `evidence` 必须指向仓库内产物。`verificationDepth` 的条件是「evidenceLevel≠self 时必填，字段名永久不可删」（R7）。
5. `handoff.exitCode` 只能是 0、5 或（仅 cannot-recover）6，且必须与 §2.4 一致；不得出现 2/3/4。
6. `lastVerified` 不得是未来日期；不得手填「今天」而不实测。
7. `verify` 必填且 ≥1；它不是 limits 的复述，必须是可执行的判定（命令或产物）；删条目须升 major。
8. `unverified` 键必须存在；空数组合法（= 无已知未验证项），缺省非法。新增未验证项不升版本；删除未验证项（声称已解决）必须附证据。
9. `selectable` 只能是布尔；false 的路线不得出现在任何 verdict 的 route 里，只能出现在 `ambiguous.candidates`。解除需一手证据并升 minor。
10. 版本规则：改 id/删 limit/改 exitCode 绑定/改 evidenceLevel 或 selectable 语义 ⇒ major；新增可选字段（如 `notes`）⇒ minor。

## 4. 校验方式

1. 解析注册表 JSON 后断言：id 集合等于上述 10 个 id 且无重复。
2. 每条 `limits.length >= 1`、每条 `text` 非空且不含换行。
3. `detect.apk` 为空时 `apkUnavailableReason` 非空；source 路线的 `detect.source` 至少 1 条。
4. `evidenceLevel` 属于四值枚举；`verificationDepth` ∈ {`entry-level`,`full-read`,`reproduced`,`repo-read`}，其中 `repo-read` 仅 evidenceLevel=self 使用；非 self 必须有 `verificationDepth` 与 ≥1 个 `http` 链接；self 的 `evidence` 必须指向仓库内产物（out/verify 等）。
5. `lastVerified` 匹配 `YYYY-MM-DD` 且不晚于今天。
6. 交叉检查：`kmp-logic-reuse` 与 `kmp-cmp-reuse` 的 limits 都必须出现「HarmonyOS target / 未核实」语义；缺一条即回归失败。
7. 与 docs/contracts/stack-verdict.md 联检：verdict 中出现的每个 route（`.projectRoute.route` 或 `moduleRoutes[].route`）必须在本表；本表每条 handoff.exitCode 必须与 docs/contracts/gate-exit-codes.md 的映射表一致。
8. 与 apk2hap-cli/docs/migration-routes.md 联检：两文件的 10 个 route id 集合必须相等；证据级别不一致时以该文件 §4 为准并在此登记。
9. `verify` 非空、`unverified` 键存在（可为空数组）、`selectable` 为布尔。
10. `kmp-cmp-reuse.selectable === false` 且其 `unverified` 非空（CMP target 必须列进未验证）。
11. `selectable=false` 的 id 不得出现在任何 verdict 的 `route`；出现在 `ambiguous.candidates` 才算合规。
12. `preconditions` 每项必须有非空 `passCriteria`，且不得与 `check` 全文相同（同义重复即失败）；与 handoff-pack 的 `preconditions[].passCriteria` 对齐（E1）。**重复判定为逐字符比较，不做空白/标点归一化；同义改写需人工审（F2）。**

## 5. 已知未覆盖

1. **CMP 的 HarmonyOS target 无一手证据**（report.md:54c）：kmp-cmp-reuse 的 blocking precondition 无法在仓库内证明，只能交接后核实；因此该条 `selectable=false`（Lead 裁决 #8），判定器不得自动选它。
2. **无真实 Flutter / RN 工程与真实 APK**：两条最依赖产物的路线只在合成夹具上验证过（report.md:54a）。
3. 真实工程的 monorepo、Flutter add-to-app、RN 新架构形态未覆盖（report.md:50）。
4. `electron-desktop` 的 APK 侧完全不可判（report.md:15），桌面包转 HarmonyOS 的承载方式未验证。
5. `arkweb-host` 只复用 web 资产；Rust / 原生核心不可复用（report.md:25 实测 lx-music-rev）。
6. **路线优先级不是仲裁**：「默认偏 source-translate、kmp 只在强证据下允许」（report.md:45）是判定策略，写在 docs/contracts/stack-verdict.md，不在本表；本表只登记路线能力。
7. `lastVerified` 没有自动续期机制；路线证据会随上游生态变化而失效，当前只能靠人工重测。
8. **注册表落地文件位置未定**：建议 `apk2hap-cli/rules/migration-routes.json`；本任务只允许新建 docs/contracts/，因此 v1 以本文件 §2.2/§2.3 为准，落地需另开卡。
9. **与 apk2hap-cli/docs/migration-routes.md 的关系已定**：该文件是「路线表」，证据级别取自它的 §4/§8；字段命名以 docs/contracts/stack-verdict.md 为准（Lead 裁决 #2：`projectRoute{route,...}`、`moduleRoutes[].route`、`residual.modules|members`），该文件作者负责对齐，本契约不再保留待裁决项；两文件 id 集合必须一致。
10. **证据只到「条目级」**：gitcode / gitee / npm / 华为文档均为 Lead 提供或搜索摘要，未直连、未跑工具链（apk2hap-cli/docs/migration-routes.md:8、§8）；official/ecosystem 在本契约里不等于「本地可复现」。
11. **R8 数字来源**：Electron 支持率 1,294 条 / 66 模块 / 998 支持 / 77.1% 来自 out/refs-electron-ohos（api-index.md、api-modules.md、README.md，2026-11-21），条目级复核见 apk2hap-cli/docs/migration-routes.md:168；「22 文件基线」指 legado 闭包 22 文件（docs/case-runner.md:195、docs/tooling-backlog.md:68），本轮未重跑。上述数字不在本注册表字段内，只在本条登记来源。
13. **Cordova / Ionic 两条 hybrid 路线未实测**：仓库数（82/77、50/44）、手工集成 openssl、Cordova CLI 无 `build`/`run`、Ionic `buildapp` 仅 Windows 均为条目级证据，未真机验证（H1）。
12. **`passCriteria` 重复判定是逐字符比较**（F2）：只有与 `check` 完全相同的字符串会被机械拦下；只差空白、标点或同义改写的重复不会被发现，需人工审。

## 变更记录

| 契约版本 | 日期 | 变更 | 升版 |
|---|---|---|---|
| 1 | 2026-11-21 | 初版 8 条路线（id/title/detect/preconditions/handoff/limits/evidenceLevel/lastVerified） | — |
| 1（v1.1） | 2026-11-21 | 补 `verify`/`unverified`/`selectable`/`verificationDepth`；cannot-recover 终局码 6；命名定稿（Lead #1/#2/#6/#8） | 否（新增字段，minor） |
| 1（v1.2） | 2026-11-21 | kind 与栈解耦说明；cannot-recover 判据改为「kind≠unknown 且无路线可匹配」；6 收窄；补 schemaVersion 与数字来源（R1/R2/R6/R7/R8） | 否（字段未变，minor） |
| 1（v1.2） | 2026-11-21 | `packSchema` 引用随 handoff-pack/2 更新，字段未变，不升版；避免后人误以为漏升 | **否（明确不升版）** |
| 2 | 2026-11-21 | `preconditions[]` 增加必填 `passCriteria`（E1）；新增 §2.6 `--routes` 运行时说明与 `E_ROUTES_REGISTRY`（E4） | **是（必填字段新增，破坏性，升 2）** |
| 2（v2.1） | 2026-11-21 | 明确 `passCriteria` 与 `check` 的重复判定为逐字符比较，不做归一化；同义改写需人工审（F2） | 否（校验说明澄清，非字段变更） |
| 3 | 2026-11-21 | 新增 `recompile-cordova` / `recompile-ionic` 两条 hybrid 路线 id（8→10），登记 WebView 托管、源码+Har 内嵌、原生桥、必须重编译及 openssl/CLI 限制（H1） | **是（id 集合变更，破坏性，升 3）** |
