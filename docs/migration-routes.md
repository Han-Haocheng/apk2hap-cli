# 十条迁移路线表（APK → HAP）

[文档索引](../../docs/README.md)

> 位置：本文件与同目录 [contracts/](contracts/)（migration-route、handoff-pack）随 `apk2hap-cli` 包走（独立仓形态仍是包内 `docs/`）；其余文档在容器根 [docs/](../../docs/)。

> 用途：给人和 Agent 同一份可查的路线判定与交接口径；只描述「怎么判、交给谁、怎么算成功、不覆盖什么」，不描述实现。
> 骨架：每条路线固定十项，缺一项即不合格（§6 有机械校验）。
> 证据纪律：数字带来源；不确定写「未核实」，不写成结论；不写宣传语。
> 日期：2026-11-21。本轮作者只做到条目级复核（华为官方文档条目、Aki 仓库条目）；网页直连在本环境被 SSRF 策略拦截，外部事实沿用 Lead 本轮已核实证据，未运行 Flutter/RN/KMP/Electron 工具链，未真机验证（复核深度见 §8）。

## 1. 怎么用

1. 拿输入形态（源码树 / APK zip 列表）先过 §4 总表，筛出候选路线。
2. 打开候选路线第 3 行「检测判据」，逐项对照源码文件与 zip 内路径；判据是"与"关系，不是看到关键词就算命中。
3. 命中后按 §2 写 verdict：`projectRoute` + `moduleRoutes[]` + `residual`（三键必填；形状以 [docs/contracts/stack-verdict.md](../../docs/contracts/stack-verdict.md) 为准）。
4. 任一判定层 `confidence=low` 或 `ambiguous` 非空 → 该层 `route=null`、`requiresHuman=true`（规则 C），不得挑"最接近的路线"。
5. 按第 5 行交接：`null` 表示本工具执行（退出码 0），否则交外部工具链并附交接包（退出码 5）。
6. 按第 6 行验收；确认无法源码级迁移才落 `cannot-recover`，且必须带证据。

## 2. 路由记录：字段以契约定义，本表只定路线

判定输出（verdict）的字段、层级与低置信度约束**不在本文档定义**，一律以 [stack-verdict.md](../../docs/contracts/stack-verdict.md) 为准；交接包见 [handoff-pack.md](contracts/handoff-pack.md)，退出码见 [gate-exit-codes.md](../../docs/contracts/gate-exit-codes.md)。本节只写三条与「路线」直接相关的规则。

| 规则 | 内容 | 落到契约 |
|---|---|---|
| A 粒度 | `projectRoute` 是项目默认；`moduleRoutes[]` 逐模块，允许与默认不同；`residual` 必须显式出现，缺键即契约失败 | stack-verdict §2.1–2.2 |
| B 转写白名单 | 默认不转写；只有 `residual.modules` / `residual.members` 列明的模块/成员进入二阶段转写；空白名单合法 | stack-verdict §2.2、translation-policy |
| C 低置信度 | `confidence=low` 或 `ambiguous` 非空 ⇒ `projectRoute.route=null`、`requiresHuman=true`，退出码 2；`moduleRoutes` 仍逐模块一条，判不了的模块 `route=null`，**数组不得为空** | stack-verdict §2.3、gate-exit-codes §2.3 |

> 本表**不复述** verdict 的字段名与嵌套（那是契约的事，复制一份就会漂移）。`projectRoute` 永远是对象：`projectRoute.route=null` 表示"还判不了"（退出码 2）；`projectRoute.route="cannot-recover"` 表示"已判定不可迁移"，且只有**全体模块均不可迁移、无 external** 时才推到退出码 6。

> `selectable=false` 的路线（当前仅 kmp-cmp-reuse）：已登记、可查文档，但判定器不得自动选中；遇到时按规则 C 的形态给 `projectRoute.route=null`、`requiresHuman=true`，候选写进 `ambiguous.candidates`（`moduleRoutes` 仍逐模块一条，本模块 `route=null`）。

## 3. 退出码

| 码 | 含义 | 触发条件 | 必须产物 |
|---:|---|---|---|
| 0 | 本工具执行（允许部分模块 blocked） | 至少一个模块可执行，且无 external；被 blocked 的模块写进 `verdict.blockers` 并打印 | verdict + residual + blockers |
| 5 | 存在 external 依赖，路线交外部工具链 | 任一项目/模块路线为 external | verdict + residual + handoffPack（handoff-pack/2，含 limits 原文）+ stdout 原样打印 limits |
| 6 | 本次运行没有任何可执行部分（terminal，无交接） | **全部**模块均 `cannot-recover`，且无 external | verdict（`projectRoute.route="cannot-recover"` + 证据），不产交接包、不执行 |
| 2 | 输入不合法，或无法判定 | 缺/坏输入、`low`、`ambiguous` 非空、`kind=unknown`；此时 `projectRoute.route=null` | 可无 verdict；必须带 reason，人工确认 |
| 1 | 执行失败 | 判定完成但读写/写包/内部异常 | 错误信息 + 已落盘部分产物 |
| 3 | **已占用**：adapt-arkts 残留、gen-golden 输出不稳定、diff-gate needs-review、case 必需 stage SKIP | 四个既有工具 | 不得复用（[gate-exit-codes](../../docs/contracts/gate-exit-codes.md) §2.2） |
| 4 | **已占用**：gen-golden 缺 harness | gen-golden | 不得复用（同表 §2.2） |

> 判定/路由入口永不返回 3/4。优先级 **2 > 1 > 5 > 0 > 6**：6 只在"没有任何可执行部分"时出现；部分模块 blocked 不是失败，按 0 处理并把 blocked 模块写进 `verdict.blockers`（必须打印）；external 永远是 5。

> 例子（legado）：`modules:rhino` 带 Rhino 动态脚本，落 `cannot-recover`；app、modules:book 仍可迁移 → 整体退出码 **0**，`verdict.blockers` 含 rhino 并打印，**不是 6**。这是"部分可执行 + 部分 blocked"的标准形态。

> 现有工具口径：[tools.md](../../docs/tools.md):35（adapt 0/1/2/3）、`apk2hap-cli/src/orchestration/port.ts:89`（port 0/1/2）。

## 4. 路线总表

| # | route id | 一句话 | 需源码 | 执行方（退出码） | 证据级别 / depth |
|---:|---|---|---|---|---|
| 1 | [source-translate](#51-source-translate) | 源码级重写：机械适配 + 白名单内的语义转写 | 是 | 本工具（0） | self / repo-read |
| 2 | [kmp-logic-reuse](#52-kmp-logic-reuse) | KMP 只复用逻辑，UI 重写，Kotlin 经 C ABI/N-API 给 ArkTS | 是 | 外部（5） | ecosystem / entry-level |
| 3 | [kmp-cmp-reuse](#53-kmp-cmp-reuse) | KMP + CMP 连 UI 一起复用（HarmonyOS target） | 是 | 外部（5）；**selectable=false** | ecosystem / entry-level（target 未核实） |
| 4 | [recompile-flutter](#54-recompile-flutter) | Flutter 代码不动，用 OHOS 版 Flutter 重编 HAP | 是 | 外部（5） | ecosystem / entry-level |
| 5 | [recompile-rn](#55-recompile-rn) | RN 代码不动，按 ohos RN 适配清单重打包 | 是 | 外部（5） | ecosystem / entry-level |
| 6 | [recompile-cordova](#56-recompile-cordova) | Cordova 工程不动，用 hcordova + @cordova-ohos 重建 HAP | 是 | 外部（5） | ecosystem / entry-level |
| 7 | [recompile-ionic](#57-recompile-ionic) | Ionic/Capacitor 工程不动，用 hionic + openHarmony-capacitor 重建 HAP | 是 | 外部（5） | ecosystem / entry-level |
| 8 | [electron-desktop](#58-electron-desktop) | Electron 运行时 + ArkTS 桥接套件，跑桌面应用 | 是（或可解包 asar） | 外部（5） | ecosystem + community / entry-level |
| 9 | [arkweb-host](#59-arkweb-host) | 不迁 Web 代码，装进 ArkWeb 并用 JSBridge 给原生能力 | 否（Web 资产即可） | 外部（5） | official / entry-level |
| 10 | [cannot-recover](#510-cannot-recover) | 判定不可源码级迁移，出证据，不转写 | 不限 | 本工具判定（0 或 6，视是否还有可执行部分） | self / repo-read |

> `selectable`：`kmp-cmp-reuse` = false（登记但不可自动选中；遇到时 `projectRoute.route=null`、requiresHuman=true、`ambiguous.candidates` 列出本条）；其余 9 条 = true。

## 5. 路线详情（固定十项）

十项与注册表字段的对应（注册表字段见 [migration-route.md](contracts/migration-route.md) §2.1；`selectable` / `verify` / `unverified` 为 2026-11-21 裁决新增，契约已定稿 schema 2）：

| 十项 | 注册表字段 | 说明 |
|---|---|---|
| 1 route id / 定义 | `id` / `title` | id 是判定、退出码、交接包的连接键；本表 10 条，契约 registry 同步见 §7.2 D6 |
| 2 技术栈与 UI 范式 | 无对应 | 本表补充，用于人工判断 |
| 3 检测判据 | `detect.source[]` / `detect.apk[]` | APK 不可判时 `detect.apk=[]` + `apkUnavailableReason` |
| 4 前置条件 | `preconditions[]` | `blocking=true` 表示未满足不得执行 |
| 5 交接方式 | `handoff{kind,exitCode,packSchema,steps[]}` | kind：internal / external / none |
| 6 验收方式 | `verify` | 2026-11-21 裁决改为必填（原先只由 `handoff.steps[].successCriteria` 部分覆盖） |
| 7 limits | `limits[]` | 必填非空，单条可原样打印 |
| 8 证据级别 | `evidenceLevel` + `verificationDepth` | `verificationDepth` 四值枚举：`entry-level`/`repo-read`/`full-read`/`reproduced`；`repo-read` 仅 evidenceLevel=self 可用；非 self 时 depth 必填 |
| 9 日期与链接 | `lastVerified` + `evidence[]` | 日期不得晚于今天 |
| 10 未验证项 | `unverified` | 2026-11-21 裁决改为必填 |
| 附 | `selectable` | false = 登记但不可自动选中（当前仅 kmp-cmp-reuse） |

### 5.1 source-translate

| # | 字段 | 内容 |
|---:|---|---|
| 1 | route id / 定义 | **source-translate**：把源码逻辑转成本项目 TS，再经 `adapt-arkts` 到 ArkTS；机械部分确定性改写，其余按白名单做语义转写。不迁移 UI 等价。 |
| 2 | 适用技术栈与 UI 范式 | Android JVM（Kotlin/Java）、JS/TS 生态的纯逻辑与数据层；UI 范式不限，因为 UI 不在本路线。 |
| 3 | 检测判据（源码 / APK） | 源码：`apk2hap-cli/src/main/java` 或 `apk2hap-cli/src/main/kotlin`、`build.gradle(.kts)`、`AndroidManifest.xml`，逻辑能抽出闭包；**无**第 5.2–5.9 的框架标记。APK：`classes.dex`（可多 dex）、`resources.arsc`、普通 JNI `lib/*/lib*.so`；**无** `libflutter.so`、`libhermes*.so`、`libreactnativejni.so`、`resources/app.asar`；APK 侧只能排除指纹、不能证明源码可迁（源码路线不适用于纯 APK 输入；纯 APK 另走 apk 分支判据）。 |
| 4 | 前置条件 | Node >= 22（[package.json](../package.json) `engines`）；闭包 + golden（`gen-golden` 缺 harness 时 exit 4，[apk2hap-cli/skills/apk2hap-cli/SKILL.md](../skills/apk2hap-cli/SKILL.md)）；JVM 目标需 `javac`/`java`；必须有源码，纯 APK 不适用。 |
| 5 | 交接方式 | null（本工具执行）：`node cli/port.ts`（L2–L6 九阶段）、`apk2hap-cli/cli/adapt-arkts.ts`、`apk2hap-cli/cli/transcribe-pack.ts`。 |
| 6 | 验收方式 | `verify-fidelity` 100% 且无缺失场景（[docs/workflow.md](../../docs/workflow.md):107）；`adapt` 残留 0，或书面 `--allow-residuals` 例外（[docs/workflow.md](../../docs/workflow.md):93、:108）；`reachability-probe` 0 个 ArkTS 错误（`apk2hap-cli/src/arkts/reachability-probe.ts:17`）。 |
| 7 | 能力边界 limits | ① 不迁移 UI：Canvas、自定义 Layout、动画、手势、WebView、AndroidView 不自动转写（[manual-reduction](../../docs/manual-reduction.md):153）；② 不保证跨文件类型语义自动闭合（[positioning](../../docs/positioning.md):61），靠 residual 人工；③ 只接受能建 golden 的行为——legado web 案例 95.4% 代码建不出 golden（[js-ts-candidates](../../docs/js-ts-candidates.md):151）；④ N 类（Rhino/JNI/Cronet/libarchive）不进本路线（[manual-reduction](../../docs/manual-reduction.md) §1：65 文件 / 10,263 行 / 2.54%）；⑤ 可机械化率按行 3.7%（A 类 588/15,798 行，100 槽）、需语义 80.3%（12,680/15,798 行）：**分母是闭包内 agent 可写行（15,798 行）**，本轮实测，脚本在 `out/verify/`（未入库）；与 manual-reduction §1 的 A 类 6.82%（分母全仓 404,343 行）不可直接比较。 |
| 8 | 证据级别 / verificationDepth | self；verificationDepth：repo-read（读本仓文档/代码，未跑真实样本） |
| 9 | 最后核实日期 + 依据链接 | 2026-11-21；[docs/workflow.md](../../docs/workflow.md):93,107–108、[docs/tools.md](../../docs/tools.md):35、[docs/manual-reduction.md](../../docs/manual-reduction.md)、[docs/positioning.md](../../docs/positioning.md):61、[docs/js-ts-candidates.md](../../docs/js-ts-candidates.md):151。 |
| 10 | 未验证项 | ① 3.7% / 80.3% / 588 行只能在本机 `out/verify/` 存在时复算，入库文档标注「本轮实测、跨环境不可复算」；② 22 文件基线（[review-report.md](../../docs/review-report.md)）本轮未重跑，标注「本轮实测、跨环境不可复算」；③ UI 等价无验证方法（不在范围）；④ 未建立"哪些 Android 依赖会自动断"的识别清单。 |

### 5.2 kmp-logic-reuse

| # | 字段 | 内容 |
|---:|---|---|
| 1 | route id / 定义 | **kmp-logic-reuse**：KMP 共享 Kotlin 逻辑继续复用，UI 用 ArkTS/ArkUI 重写；Kotlin 编成 ohos target 库，经 C ABI + N-API + JSON 暴露给 ArkTS。 |
| 2 | 适用技术栈与 UI 范式 | Kotlin Multiplatform 共享业务逻辑（commonMain）；原 UI 可为 Compose、SwiftUI 或 Android View，均不复用。 |
| 3 | 检测判据（源码 / APK） | 源码：`build.gradle(.kts)` 含 `kotlin("multiplatform")` 或 `org.jetbrains.kotlin.multiplatform`；存在 `apk2hap-cli/src/commonMain`、`apk2hap-cli/src/androidMain`、`apk2hap-cli/src/iosMain`；`gradle/libs.versions.toml` 有 Kotlin 版本；共享模块无 CMP UI 依赖。APK：dex 含 `kotlin/jvm/internal/*`、zip 内 `META-INF/*.kotlin_module`；**通常没有专属 .so**；契约直接记「APK 不可判」（KMP 元数据不在 APK 内），必须看源码。 |
| 4 | 前置条件 | CPF-KMP-CMP 已发布 2.2.21-1.0.0 / 1.9.2-1.0.0（[gitcode.com/CPF-KMP-CMP](https://gitcode.com/CPF-KMP-CMP)）；`kotlin { }` 注册 `ohosArm64()` / `ohosX64()`；需源码（Gradle 工程）与 JDK（版本门槛未核实）。 |
| 5 | 交接方式 | 外部：[gitcode.com/CPF-KMP-CMP](https://gitcode.com/CPF-KMP-CMP)；交付 target 声明 `ohosArm64()`/`ohosX64()` 与具体 Gradle task（task 名未核实，以仓库 usage 为准）。交接包：共享模块清单 + target 声明 + 版本矩阵。 |
| 6 | 验收方式 | `ohosArm64` 与 `ohosX64` 两个产物都能加载；ArkTS 经 C ABI + N-API + JSON 调到的结果与 Kotlin 侧 golden/单测一致；ArkTS 侧 0 编译错误。 |
| 7 | 能力边界 limits | ① 不复用 UI：Compose/SwiftUI/Android View 全部要重写；② ArkTS 不能直接持有 Kotlin 对象，必须 C ABI + N-API + JSON，序列化与生命周期成本不可忽略；③ 依赖 Android/JVM-only API 的代码在 ohos target 编译失败，未逐 API 建清单；④ iOS-only 源集不在范围；⑤ 跨语言异常、线程、协程模型未定义。 |
| 8 | 证据级别 / verificationDepth | ecosystem；verificationDepth：entry-level（只查到仓库条目与发布物，未本地复现） |
| 9 | 最后核实日期 + 依据链接 | 2026-11-21；[gitcode.com/CPF-KMP-CMP](https://gitcode.com/CPF-KMP-CMP)、[gitee.com/openharmony-sig/aki](https://gitee.com/openharmony-sig/aki)（Aki：API >= 15、零第三方依赖，据 Lead 已核实证据）。 |
| 10 | 未验证项 | ① `ohosArm64`/`ohosX64` 产物在本项目从未构建过；② 注册 target 后的 Kotlin/AGP/DevEco 版本矩阵未核实；③ C ABI + N-API + JSON 桥接无跑通样例；④ 线程/异常/GC 语义无证据。 |

### 5.3 kmp-cmp-reuse

| # | 字段 | 内容 |
|---:|---|---|
| 1 | route id / 定义 | **kmp-cmp-reuse**：KMP 连 UI 一起复用，CMP 的 `@Composable` 直接编到 HarmonyOS target，ArkTS 只做宿主壳。 |
| 2 | 适用技术栈与 UI 范式 | Kotlin Multiplatform + Compose Multiplatform（`org.jetbrains.compose`，material3/foundation）；UI 范式为 Compose 声明式 UI。 |
| 3 | 检测判据（源码 / APK） | 源码：Gradle 含 `org.jetbrains.compose` 插件与 `compose.runtime`/`foundation`/`material3` 依赖；`commonMain` 内有 `@Composable`；`androidApp`/`iosApp` 是薄壳。APK：dex 含 `androidx/compose/**` 与 `org/jetbrains/compose/**`；Android 侧不走 Skiko，一般不出现 `libskiko*.so`；契约仍按「APK 不可判」处理。 |
| 4 | 前置条件 | CMP 的 HarmonyOS target 尚无一手证据，因此本路线登记为 `selectable=false`：已登记、文档可查，但判定器不得自动选中；遇到时 route=null、requiresHuman=true，并在 `ambiguous.candidates` 中列出本条。CPF-KMP-CMP 发布物同 5.2；`ohosArm64()`/`ohosX64()`；需源码。 |
| 5 | 交接方式 | 外部：[gitcode.com/CPF-KMP-CMP](https://gitcode.com/CPF-KMP-CMP)；交接包须含 target 声明、CMP 版本、渲染后端与验证报告（task 名未核实）。 |
| 6 | 验收方式 | HAP 内 CMP UI 可渲染、交互可达；与 Android 版做截图/交互基线比对（基线方法未定义）；ArkTS 宿主不含业务 UI。 |
| 7 | 能力边界 limits | ① 当前 `selectable=false`，不得作为结论；② 不覆盖 CMP 未实现的组件/平台 API；③ 像素级等价没有基线；④ 启动时间/性能无证据；⑤ 不覆盖 iOS/desktop 专属代码；⑥ 若后续证实 target 不可用，应改判 kmp-logic-reuse，不得复用 UI。 |
| 8 | 证据级别 / verificationDepth | ecosystem；verificationDepth：entry-level（同上；target 支持度未核实） |
| 9 | 最后核实日期 + 依据链接 | 2026-11-21；[gitcode.com/CPF-KMP-CMP](https://gitcode.com/CPF-KMP-CMP)。target 存在性本轮未取得链接，故不填。 |
| 10 | 未验证项 | ① target 是否存在/可用（关键项，决定 `selectable` 何时解除）；② 渲染后端与 Skia 依赖；③ 与 ArkUI 混排及生命周期；④ CMP 版本与 Kotlin 版本映射；⑤ `selectable=false` 的解除条件（一手证据的形态）未定义。 |

### 5.4 recompile-flutter

| # | 字段 | 内容 |
|---:|---|---|
| 1 | route id / 定义 | **recompile-flutter**：Dart/Flutter 代码不动，用 OpenHarmony 版 Flutter SDK 重新编译成 HAP。 |
| 2 | 适用技术栈与 UI 范式 | Flutter（Dart）+ Flutter 插件；UI 范式为 Flutter widget。 |
| 3 | 检测判据（源码 / APK） | 源码：`pubspec.yaml` 含 `flutter:` sdk 依赖、`lib/main.dart`、`android/`+`ios/`、`.metadata`。APK：`lib/*/libflutter.so`、`assets/flutter_assets/**`（`AssetManifest.json`、`kernel_blob.bin`）；release 包另有 `lib/*/libapp.so`（AOT）。 |
| 4 | 前置条件 | [gitcode.com/CPF-Flutter/flutter_flutter](https://gitcode.com/CPF-Flutter/flutter_flutter)；OpenHarmony SDK API12；DevEco Studio 或 command-line-tools 5.0；JDK17；需源码（Dart）。本项目机器当前没有 flutter（[docs/language-adapters.md](../../docs/language-adapters.md):13，2026-11-10）。 |
| 5 | 交接方式 | 外部 Flutter-OHOS 工具链：`flutter create --platforms ohos` 生成 `ohos/` 工程，`flutter build hap --release` 出包；产物 `ohos/entry/build/default/outputs/default/entry-default-signed.hap`。 |
| 6 | 验收方式 | `flutter build hap --release` exit 0 且产出 signed hap；安装启动；主要页面 smoke（不做像素等价承诺）。 |
| 7 | 能力边界 limits | ① 不覆盖无 ohos 实现的 plugin、自写 Platform Channel、依赖 Google 服务的插件；② 不覆盖从已发 APK 反推 Dart（无源码即不可用）；③ 不保证 UI/性能等价；④ 已核实的组合只有 API12 + 工具链 5.0（据 Lead 证据），其它版本未核实。 |
| 8 | 证据级别 / verificationDepth | ecosystem；verificationDepth：entry-level（只查到仓库条目与工具链版本，未本地复现） |
| 9 | 最后核实日期 + 依据链接 | 2026-11-21；[gitcode.com/CPF-Flutter/flutter_flutter](https://gitcode.com/CPF-Flutter/flutter_flutter)、[docs/language-adapters.md](../../docs/language-adapters.md):13/141（本机无 flutter、0 个 dart 文件）。 |
| 10 | 未验证项 | ① 本机未装该 SDK、0 个 Dart 文件，未跑通 `build hap`；② 插件覆盖率无数据；③ API12 之外的兼容性；④ signed hap 的签名链与装机流程未核实。 |

### 5.5 recompile-rn

| # | 字段 | 内容 |
|---:|---|---|
| 1 | route id / 定义 | **recompile-rn**：React Native 的 JS/TS 不动，换成 OpenHarmony 的 RN 适配层与原生模块，重新打包 HAP。 |
| 2 | 适用技术栈与 UI 范式 | React Native（JS/TS + native modules）、Metro 打包；UI 范式为 RN 组件树。 |
| 3 | 检测判据（源码 / APK） | 源码：`package.json` 含 `react-native`、`index.js` 或 `App.tsx`、`metro.config.js`、`react-native.config.js`、`android/`。APK：`lib/*/libhermes.so`、`lib/*/libreactnativejni.so`、`assets/index.android.bundle`（Hermes 字节码或 JS bundle）。 |
| 4 | 前置条件 | [gitcode.com/CPF-RN/ohos_react_native](https://gitcode.com/CPF-RN/ohos_react_native) + 适配清单 [gitcode.com/CPF-RN/usage-docs](https://gitcode.com/CPF-RN/usage-docs)；需源码；RN/Node 版本门槛未核实。 |
| 5 | 交接方式 | 外部：按 usage-docs 清单替换/适配第三方库与原生模块，再走 ohos RN 工程构建；命令以 usage-docs 为准（未核实）。交接包：依赖清单 + 需替换库 + 原生模块清单。 |
| 6 | 验收方式 | HAP 构建成功；关键页面 smoke；每个被替换的 native module 在 ohos 侧有实现并通过其单测（清单来自 usage-docs）。 |
| 7 | 能力边界 limits | ① 不覆盖无 ohos 实现的 native module；② 不覆盖 Hermes 字节码/引擎版本差异；③ 不覆盖从 bundle 反推源码；④ 不保证 UI/性能等价；⑤ Expo/托管服务的适用性未核实。 |
| 8 | 证据级别 / verificationDepth | ecosystem；verificationDepth：entry-level（只查到仓库条目与适配清单，未本地复现） |
| 9 | 最后核实日期 + 依据链接 | 2026-11-21；[gitcode.com/CPF-RN/ohos_react_native](https://gitcode.com/CPF-RN/ohos_react_native)、[gitcode.com/CPF-RN/usage-docs](https://gitcode.com/CPF-RN/usage-docs)。 |
| 10 | 未验证项 | ① RN 版本矩阵与 usage-docs 条目数未核实；② 本项目未跑通；③ 第三方库覆盖率无数据；④ Expo 适用性未核实；⑤ 产物 HAP 的 native ABI 拆分未核实。 |

### 5.6 recompile-cordova

| # | 字段 | 内容 |
|---:|---|---|
| 1 | route id / 定义 | **recompile-cordova**：保留 Cordova 工程与 Web 代码，用 OpenHarmony 版 Cordova 工具链（`hcordova` + `@cordova-ohos/ohos`）重建 HAP；形态是 WebView 托管 + 源码 Har 模块内嵌 + 原生桥，必须重编译。 |
| 2 | 适用技术栈与 UI 范式 | Cordova（HTML/JS/CSS + `cordova-plugin-*`）；UI 范式为 WebView 承载的 Web 页面 + 原生壳。 |
| 3 | 检测判据（源码 / APK） | 源码：`config.xml`（`<widget>`）、`www/index.html` + `cordova.js`/`cordova_plugins.js`、`package.json` 含 `cordova` 字段（platforms/plugins）、`plugins/cordova-plugin-*/`。APK：`assets/www/**` + `assets/www/config.xml`（Cordova 资产典型形态）+ `assets/www/cordova.js`。 |
| 4 | 前置条件 | OpenHarmony SDK API12+；DevEco 5.0+；编译前**必须手工集成 openssl**，否则链接失败；Node >=16（推荐 18）；框架 npm `@cordova-ohos/ohos` 14.0.2（基于 cordova-android 14.0.1）、CLI npm `hcordova` 1.0.7（对标 cordova 13.0.0）；需源码。 |
| 5 | 交接方式 | 外部：[gitcode.com/CPF-Cordova](https://gitcode.com/CPF-Cordova)（82 仓库 = 77 插件 + 5 基建）；命令 `hcordova create` → `hcordova platform add ohos` → `hcordova plugin add cordova-plugin-xxx --platform ohos`；**CLI 没有 build/run**，必须由 DevEco 编译签名出 HAP。交接包：已鸿蒙化插件清单（`@cordova-ohos/*`）+ openssl 集成说明 + www 落位说明。 |
| 6 | 验收方式 | `hcordova platform add ohos` 成功；DevEco 编译签名出 HAP；安装启动；`rawfile/www` 页面加载无白屏；已鸿蒙化插件的调用链通。 |
| 7 | 能力边界 limits | ① 原生能力只认已鸿蒙化插件（77 个，包名 `@cordova-ohos/*`），未鸿蒙化的原版插件不能直接用，须自写 ArkTS/C++ 插件；② 本工具不执行构建：CLI 无 build/run，只交接给 DevEco；③ h5 资源必须落 `entry/src/main/resources/rawfile/www`（index.html + cordova.js/cordova_plugins.js 齐备）；④ rawfile 不能用 `file://`，必须用虚拟域 `https://www.example.com`；⑤ WebAttribute 动态属性设置不支持（抛 Method not implemented）；⑥ p12 客户端证书不支持别名，iframe 三方 cookie 需 `SameSite=None;Secure`；⑦ 插件 engines 声明 `@cordova-ohos/ohos>=2.0.0` 而框架已 14.0.2，版本错位风险未验证。 |
| 8 | 证据级别 / verificationDepth | ecosystem（CPF 生态组织）；verificationDepth：entry-level（只读 README 与包元数据，未本地跑通构建） |
| 9 | 最后核实日期 + 依据链接 | 2026-11-21；[gitcode.com/CPF-Cordova](https://gitcode.com/CPF-Cordova)；npm `@cordova-ohos/ohos` 14.0.2、`hcordova` 1.0.7。 |
| 10 | 未验证项 | ① 77 个插件的生态覆盖率未逐一核对；② 未在本地跑通 `hcordova create`/`platform add` 与 DevEco 编译；③ 插件 engines（`>=2.0.0`）与框架 14.0.2 的版本错位风险未验证；④ openssl 手工集成步骤未复核；⑤ SDK API12+/DevEco 5.0+ 之外的兼容性未核实。 |

### 5.7 recompile-ionic

| # | 字段 | 内容 |
|---:|---|---|
| 1 | route id / 定义 | **recompile-ionic**：保留 Ionic/Capacitor 工程与 Web 代码，用 OpenHarmony 版 Capacitor（`openHarmony-capacitor` + `hionic`）重建 HAP；形态是 WebView 托管 + 源码 Har 模块内嵌 + 原生桥，必须重编译。 |
| 2 | 适用技术栈与 UI 范式 | Ionic（Angular/React/Vue）+ Capacitor 插件；UI 范式为 WebView 承载的 Web 页面 + 原生壳。 |
| 3 | 检测判据（源码 / APK） | 源码：`capacitor.config.ts`/`capacitor.config.json`、`ionic.config.json`、`package.json` 含 `@ionic/*` 或 `@capacitor/*` 依赖、`dist/` 或 `www/` 资产、Capacitor 生成的 `android/`。APK：`assets/public/**` + `assets/capacitor.config.json`；Cordova 风格混合包则为 `assets/www/**` + (config.xml 或 capacitor.config)。 |
| 4 | 前置条件 | OpenHarmony 5.0+；实测 SDK 5.0.5(17)、DevEco 6.0.0；必须集成 openssl 3.5；Node >=16；框架 `openHarmony-capacitor` 8.0.0-ohos-8.0.2（基于 `@capacitor/android` 8.0.0），**没有 npm 发行，必须 vendor 源码 `file:./capacitor`**；CLI `hionic`（bin `hcap`）2.1.16（基于 `@ionic/cli` 2.1.15）；需源码。 |
| 5 | 交接方式 | 外部：[gitcode.com/CPF-Ionic](https://gitcode.com/CPF-Ionic)（50 仓库 = 44 插件 + 6 基建）；命令 `hionic start`/`hionic init` → `hionic platform add openharmony` → `hionic plugin add @capacitor/camera` → `hionic buildui` → `hionic buildapp openharmony`（**限 Windows**）→ `hionic run openharmony`。交接包：插件清单（44 个：29 个官方 `@capacitor-ohos/*` + 15 个 `@ionic-native/*`）+ vendor capacitor 说明 + Windows 构建限制。 |
| 6 | 验收方式 | `hionic platform add openharmony` 成功；`hionic buildui` 产出 UI 资产；`hionic buildapp openharmony`（Windows）成功；`hionic run openharmony` 装机启动；已覆盖插件的调用链通。 |
| 7 | 能力边界 limits | ① 原生能力只认已鸿蒙化插件（44 个，包名 `@capacitor-ohos/*`），未覆盖的须自写 ArkTS/C++ 插件；② `hionic buildapp openharmony` **限 Windows**，跨平台/CI 流程不可用；③ 框架无 npm 发行，必须 vendor 源码 `file:./capacitor`；④ h5 资源落 `rawfile/www`，不能用 `file://`，须用虚拟域 `https://www.example.com`；⑤ WebAttribute 动态属性设置不支持（Method not implemented）；⑥ p12 不支持别名，iframe 三方 cookie 需 `SameSite=None;Secure`；⑦ 版本按 tag 隔离（8.0.0-ohos-8.0.2 / 3.0.0-ohos-3.0.2 / 5.36.0-ohos-5.36.1 混线），选错 tag 的风险未验证；⑧ 本工具不执行构建。 |
| 8 | 证据级别 / verificationDepth | ecosystem（CPF 生态组织）；verificationDepth：entry-level（只读 README 与包元数据，未本地跑通构建） |
| 9 | 最后核实日期 + 依据链接 | 2026-11-21；[gitcode.com/CPF-Ionic](https://gitcode.com/CPF-Ionic)；`hionic` 2.1.16、`openHarmony-capacitor` 8.0.0-ohos-8.0.2。 |
| 10 | 未验证项 | ① 44 个插件的生态覆盖率未逐一核对；② 未本地跑通 `hionic` 全链路（含 Windows 构建）；③ 版本 tag 混线（8.0.0 / 3.0.0 / 5.36.0 三线）风险未验证；④ openssl 3.5 集成未复核；⑤ SDK 5.0.5(17)/DevEco 6.0.0 之外的兼容性未核实。 |

### 5.8 electron-desktop

| # | 字段 | 内容 |
|---:|---|---|
| 1 | route id / 定义 | **electron-desktop**：Electron 运行时（OHOS 源码构建）在设备上跑，ArkTS 侧经桥接套件调用，把桌面应用带到 HarmonyOS。 |
| 2 | 适用技术栈与 UI 范式 | Electron 主进程（Node）+ 渲染进程（Chromium）、JS/TS、Node 原生模块；UI 范式为 Web/Chromium 渲染。 |
| 3 | 检测判据（源码 / APK） | 源码：`package.json` 含 `electron`、`electron-builder` 或 `@electron-forge/*`、`main` 入口、`preload`；打包后 `resources/app.asar`。APK 形态：**不适用**（非 Android 输入）；安装包判据：`resources/app.asar` + `electron`/`electron.exe` + `*.dll` 或 `libnode.so`。 |
| 4 | 前置条件 | 运行时源码构建：[gitee.com/openharmony-sig/electron](https://gitee.com/openharmony-sig/electron)，需 Ubuntu 22.04、>200GB 磁盘、>32GB 内存；设备 HarmonyOS 6.0.0+、最低 API20、arm64-v8a；宿主提供 `libelectron.so` 与 `libc++_shared.so`；桥接套件 [@henan4254/electron-arkts-bridge-kit](https://www.npmjs.com/package/@henan4254/electron-arkts-bridge-kit)（npm 0.1.2 + OHPM 0.1.1，一行 init，6.0.1/6.1.1/7.0.0 真机验证）。 |
| 5 | 交接方式 | 外部：自建运行时（Ubuntu 22.04 构建机）+ 桥接套件 `init` 接入 ArkTS；命令以运行时仓与套件 README 为准（本轮未复核命令）。交接包：API 矩阵命中/未命中清单 + 宿主 .so 清单 + 构建产物。 |
| 6 | 验收方式 | 真机拉起 Electron 窗口，主进程/渲染进程 IPC 通，桥接 `init` 成功；用到的 Electron API 都在矩阵"支持"列（1294 条 / 66 模块 / 998 支持 / 77.1%；本轮实测的矩阵统计，跨环境不可复算）。 |
| 7 | 能力边界 limits | ① 不覆盖矩阵外或未支持的 API（按 998/1294，约 22.9% 条目未支持）；② 不含 Windows/macOS 专属 API 与系统集成；③ 构建环境门槛高（>200GB 磁盘、>32GB 内存），CI 成本未评估；④ Node 原生模块需重编 arm64；⑤ 不保证性能/启动等价；⑥ 依赖社区单点套件维护。 |
| 8 | 证据级别 / verificationDepth | ecosystem（运行时/矩阵）+ community（桥接套件）；verificationDepth：entry-level（条目级，未真机） |
| 9 | 最后核实日期 + 依据链接 | 2026-11-21；[gitee.com/openharmony-sig/electron](https://gitee.com/openharmony-sig/electron)、[npm: @henan4254/electron-arkts-bridge-kit](https://www.npmjs.com/package/@henan4254/electron-arkts-bridge-kit)。 |
| 10 | 未验证项 | ① 本项目未安装、未真机跑通桥接套件；② API 矩阵对应的 Electron 版本未核实；③ 6.0.0 以下/7.0.0 以上兼容性未核实；④ 一行 `init` 的确切 API 与返回未核实；⑤ 构建耗时无实测。 |

### 5.9 arkweb-host

| # | 字段 | 内容 |
|---:|---|---|
| 1 | route id / 定义 | **arkweb-host**：不迁 Web 代码，把既有 Web 资产装进系统 Web 组件，用 ArkWeb JSBridge 暴露原生能力。 |
| 2 | 适用技术栈与 UI 范式 | HTML/JS/CSS 任意前端框架（Vue/React/原生）；宿主 ArkTS/ArkUI + `@kit.ArkWeb`；UI 范式是 Web 页面 + 原生壳。 |
| 3 | 检测判据（源码 / APK） | 源码：前端工程 `index.html` + 构建产物 `dist/`（或 `www/`），`package.json` 无 `react-native`/`electron`；或有 `@tauri-apps/api` / `src-tauri`；或 Capacitor/Cordova 工程。arkweb-host 需 ≥3 分：web 栈成立 2 分；若同时有 index.html 与 vite/webpack/rollup 构建配置再 +1（两条独立证据）；tauri 依赖 +2；capacitor/cordova 或 assets/www +2。仅 index.html 无构建器 = 2 分 → low → route=null、exit 2（规则不放宽）。APK：zip 内 `assets/public/index.html`（Capacitor）、`assets/www/**`（Cordova/Ionic）、`res/raw/**`，dex 含 `android/webkit/WebView`。样例：lx-music-rev 实测 arkweb-host / high / 5 分 / exit 5。 |
| 4 | 前置条件 | ArkWeb 为平台内置，无需额外 SDK 组件；DevEco/HarmonyOS SDK 版本门槛未核实；需 Web 资产（源码或 dist），不强制 Android 源码。 |
| 5 | 交接方式 | 外部：本工具无 ArkWeb 执行实现 → 交接包（资产清单 + JSBridge 骨架 + 域名/权限白名单），由 HAP 工程（DevEco/hvigor）执行；退出码 5（external，[docs/contracts/gate-exit-codes.md](../../docs/contracts/gate-exit-codes.md) §2.3）。 |
| 6 | 验收方式 | HAP 内 Web 组件加载资产，无白屏/跨域错误；`registerJavaScriptProxy`（或替代接口 `registerJavaScriptProxyEx`）/ `javaScriptProxy` 注入的对象能被页面同步调用；NDK JSBridge（如需）通。 |
| 7 | 能力边界 limits | ① 不做 Web API→原生能力的等价映射，逐 API 手写；② 不覆盖 Android WebView 私有行为差异（`addJavascriptInterface` 语义、`file://` 访问、WebSQL/Service Worker），差异清单未建立；③ 不覆盖需 ACL 的系统权限；④ 不保证性能/离线缓存等价；⑤ 本工具当前不产出可编译 HAP 骨架；⑥ Rust/原生核心不可复用，只复用 web 资产（[docs/contracts/migration-route.md](contracts/migration-route.md) §5.5）。 |
| 8 | 证据级别 / verificationDepth | official（平台官方文档）；verificationDepth：entry-level（官方条目，未真机） |
| 9 | 最后核实日期 + 依据链接 | 2026-11-21；[页面内调用应用侧方法](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/web-in-page-app-function-invoking)、[ArkWeb NDK JSBridge](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/arkweb-ndk-jsbridge)、[Web 组件 WebviewController](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/arkts-basic-components-web-webcontroller)。 |
| 10 | 未验证项 | ① 未真机验证 JSBridge；② deprecated 接口与替代接口的关系只按官方条目转述（`registerJavaScriptProxy`→`registerJavaScriptProxyEx`、`ArkWeb_ProxyObject`→`ArkWeb_ProxyObjectWithResult`），未在目标 API 版本实测；③ WebView 私有 API 差异清单未建立；④ DevEco/SDK 门槛未核实。 |

### 5.10 cannot-recover

| # | 字段 | 内容 |
|---:|---|---|
| 1 | route id / 定义 | **cannot-recover**：判定没有源码级迁移路径，输出不可恢复结论与证据，不转写、不产半成品。 |
| 2 | 适用技术栈与 UI 范式 | 任意；典型是加固/壳、纯 native、闭源 SDK、许可禁止、只有 APK。 |
| 3 | 检测判据（源码 / APK） | 源码：`kind≠unknown` 且无任何路线可匹配 ⇒ `cannot-recover`；缺描述符不是判据（无描述符 = `kind=unknown` → exit 2）。只有 `AAR`/`JAR` 二进制、没有 `commonMain`/`apk2hap-cli/src/main` 源同样按「无路线可匹配」处理。APK：无 flutter/RN/web 指纹；无 `classes.dex`（纯 native）或 `lib/*/lib*.so` 为主；`assets/` 或 `lib/` 含加固特征（`libjiagu*.so`、`libDexHelper.so`、`libshell*.so` 等，特征清单未核实）。 |
| 4 | 前置条件 | 只需 APK/产物清单与许可结论；不需要工具链。 |
| 5 | 交接方式 | null（terminal，不产交接包）；只有**全体模块均不可迁移且无 external** 时整体才是 6。若项目仍有可迁移模块，整体为 0，本模块写进 `verdict.blockers` 并打印。 |
| 6 | 验收方式 | 报告给出可复核证据（zip 路径、许可条款、加固特征），且没有产出转写代码；人工确认结论。 |
| 7 | 能力边界 limits | ① 不处理"部分可恢复"：混合包必须拆 `moduleRoutes` 逐模块判定，不许整包 cannot-recover；② 不做法律意见，许可判断需人/法务；③ 不能证明"绝对不可恢复"，只能证明"当前证据下不可恢复"；④ 加固特征清单是经验集合，未系统核验。 |
| 8 | 证据级别 / verificationDepth | self；verificationDepth：repo-read（本仓文档与判定流程） |
| 9 | 最后核实日期 + 依据链接 | 2026-11-21；[migration-route](contracts/migration-route.md) §2.4、[gate-exit-codes](../../docs/contracts/gate-exit-codes.md)、[positioning](../../docs/positioning.md):45、本文件 §2 规则 C。 |
| 10 | 未验证项 | ① 加固特征与厂商的对应关系未核验；② "无源码即不可恢复"是政策判断，不是技术定理；③ 与 moduleRoutes 混用时的报告格式未定义；④ "已判定但不可迁移"的证据门槛未量化。 |

> **职责边界（2026-11-22 用户裁定）**：纯 APK（无源码）在本工具内的终局是 `cannot-recover`——本工具不内置 dex/arsc/manifest 反编译，只做指纹判定与原因说明。
> 外部处置：先用外部反编译工具（如 REA / reverse-engineer-anything MCP）把 APK 还原成源码树，再以 `--root` 回到源码路线（source-translate 等）。
> 本项目不承诺反编译质量，也不承担许可证、混淆、加固的合法性审查；这些均需外部工具与人处理。

## 6. 校验清单（缺一项即不合格）

| # | 检查 | 通过条件 |
|---:|---|---|
| 1 | 条目数 | `### 5.N` 恰好 10 个，N=1..10 |
| 2 | 字段数 | 每条恰好 10 行，行号 1–10 固定，无空单元格 |
| 3 | limits 非空 | 第 7 行至少 3 条，且每条说清"不覆盖什么" |
| 4 | 证据级别 / depth | 第 8 行含 evidenceLevel ⊆ {`official`,`ecosystem`,`community`,`self`}（混合时先写主级别）与 verificationDepth（四值：`entry-level`/`full-read`/`reproduced`/`repo-read`；非 self 时必填，`repo-read` 仅 evidenceLevel=self 可用） |
| 5 | 日期与链接 | 第 9 行日期格式 `YYYY-MM-DD`，且带 ≥1 个 URL 或 `docs/…:行` |
| 6 | 未验证项 | 第 10 行非空，且不能写"无"——必须列出具体不确定项 |
| 7 | 数字有源 | 正文出现的每个数字，能在同条的第 9 行或 §8 找到来源 |
| 8 | 路由记录 | 满足 §2 规则 A/B/C；`residual.modules`/`members` 显式；低置信度 `projectRoute.route=null`；`moduleRoutes` 逐模块一条（route 可为 null，数组非空） |
| 9 | 退出码 | 只用 0/5/6/2/1；3/4 只能出现在"已占用"说明里 |
| 10 | selectable | §4 标注了 selectable；kmp-cmp-reuse=false，其余为 true |

机械自检（在仓库根执行，只读；只统计 §5，避免 §3/§4/§6 的数字行干扰）：

```bash
node -e 'const s=require("fs").readFileSync("apk2hap-cli/docs/migration-routes.md","utf8");const sec=s.split("## 5. ")[1].split("## 6. ")[0];const r=sec.split("\n").filter(l=>/^\| (10|[1-9]) \| /.test(l));console.log("fieldRows",r.length,"emptyCells",r.filter(l=>l.split("|").slice(2,-1).some(c=>!c.trim())).length)'
```

期望：`fieldRows 100 emptyCells 0`。

## 7. 未核实项与裁决记录

### 7.1 未核实清单（按路线）

| route id | 关键未核实 | 影响 |
|---|---|---|
| source-translate | 3.7%/80.3% 只能在本机 `out/verify/` 复算（分母 15,798 行闭包，脚本未入库） | 入库文档无法复算，跨环境不可比 |
| kmp-logic-reuse | ohosArm64/ohosX64 产物能否加载、Gradle task 名、版本矩阵 | 5 号交接包可能不可复现 |
| kmp-cmp-reuse | CMP HarmonyOS target 是否存在/可用 | 整条路线 `selectable=false`，不能作为结论 |
| recompile-flutter | 插件覆盖率、API12 之外版本、签名链 | 只能承诺已验证组合 |
| recompile-rn | RN 版本矩阵、usage-docs 条目、第三方库覆盖率 | 适配清单可能不完整 |
| recompile-cordova | 77 个插件覆盖率、hcordova 全链路、engines 2.0.0 vs 14.0.2 | 只能承诺已验证组合 |
| recompile-ionic | 44 个插件覆盖率、hionic Windows 构建、三线 tag 混用 | 选错 tag 可能整包失败 |
| electron-desktop | 矩阵对应的 Electron 版本、套件真实跑通、构建耗时 | 77.1% 支持率的适用范围不清 |
| arkweb-host | JSBridge 真机行为、WebView 私有 API 差异、SDK 门槛 | 只到"官方文档存在"级 |
| cannot-recover | 加固特征清单、"不可迁移"的证据门槛 | 结论依赖人工判断 |

### 7.2 裁决记录（2026-11-21 已定，不是待办）

| # | 事项 | 裁决 | 落地状态 |
|---:|---|---|---|
| D1 | `kmp-cmp-reuse` 置信度 | 不采用 low+null 或 medium+blocking；新增注册表 `selectable`，本条设 false：已登记、文档可查，判定器不得自动选中，遇到时 `projectRoute.route=null`、requiresHuman=true、`ambiguous.candidates` 列出 | 已落地（契约 schema 3） |
| D2 | 契约文本（`route`、`projectRoute` 对象形态、退出码 6） | 已按裁决落地；本表只引用契约、不复述字段 | 已落地（契约 schema 3 定稿） |
| D3 | 3.7% / 80.3% / 588 行口径 | 两个口径都保留但写清分母：我们 = 闭包内 agent 可写行 15,798，本轮实测，`out/verify/` 未入库，跨环境不可复算；manual-reduction = 全仓 404,343 行 | 本表已写 |
| D4 | [README.md](../../docs/README.md) 索引 | 另开小卡处理，本卡不动 README | 待小卡 |
| D5 | 注册表字段 | 补 `verify`（验收）与 `unverified`（未验证）为必填；映射表加 `selectable` | 已落地（schema 3），本表映射已更新 |
| D6 | 注册表 id 集合 | 新增 `recompile-cordova` / `recompile-ionic`，注册表应从 8 条升到 10 条；契约第 1 条要求「改 id 集合必须升 major」，故需升 major 并同步 0/5/6 归属 | 本表已加 10 条；契约线需升 major 后联检（当前 migration-route 仍写 8 个） |

## 8. 证据来源与复核深度

| 来源 | 级别 | 用途 | 本轮复核深度 |
|---|---|---|---|
| [docs/contracts/](../../docs/contracts/)（stack-verdict / gate-exit-codes / stack-input / translation-policy）与同目录 [contracts/](contracts/)（migration-route / handoff-pack，随本文件在包内） | self | 路由字段、verdict 形状、退出码、交接包 | 读原文（同批 v1，2026-11-21） |
| [docs/workflow.md](../../docs/workflow.md):93,107–108 | self | source-translate 的验收与残留口径 | 读原文 |
| [docs/tools.md](../../docs/tools.md):35 | self | adapt-arkts 退出码 0/1/2/3 | 读原文 |
| [apk2hap-cli/src/orchestration/port.ts](../src/orchestration/port.ts):89 | self | port 退出码 0/1/2 | 读原文 |
| [apk2hap-cli/skills/apk2hap-cli/SKILL.md](../skills/apk2hap-cli/SKILL.md) | self | gen-golden exit 4 = 缺 harness（读原文，不带行号） | 读原文 |
| [docs/manual-reduction.md](../../docs/manual-reduction.md) | self | N 类规模、UI 不自动转写 | 读原文 |
| [docs/positioning.md](../../docs/positioning.md):45,61 | self | fail-closed、跨文件类型不保证 | 读原文 |
| [docs/js-ts-candidates.md](../../docs/js-ts-candidates.md):151 | self | legado web 95.4% 建不出 golden | 读原文 |
| [docs/language-adapters.md](../../docs/language-adapters.md):13,141 | self | 本机无 flutter、0 个 Dart 文件（2026-11-10） | 读原文 |
| [gitcode.com/CPF-Flutter/flutter_flutter](https://gitcode.com/CPF-Flutter/flutter_flutter) | ecosystem | Flutter-OHOS 工具链、命令、产物路径 | 条目级（Lead 证据，未直连） |
| [gitcode.com/CPF-RN/ohos_react_native](https://gitcode.com/CPF-RN/ohos_react_native) / [usage-docs](https://gitcode.com/CPF-RN/usage-docs) | ecosystem | RN-OHOS 适配层与清单 | 条目级（Lead 证据，未直连） |
| [gitcode.com/CPF-Cordova](https://gitcode.com/CPF-Cordova) | ecosystem | Cordova-OHOS 工具链、插件与版本 | 条目级（只读 README/包元数据，未跑通构建） |
| [gitcode.com/CPF-Ionic](https://gitcode.com/CPF-Ionic) | ecosystem | Ionic/Capacitor-OHOS 工具链、插件与版本 | 条目级（只读 README/包元数据，未跑通构建） |
| [gitcode.com/CPF-KMP-CMP](https://gitcode.com/CPF-KMP-CMP) | ecosystem | KMP/CMP 发布物 2.2.21-1.0.0 / 1.9.2-1.0.0 | 条目级（Lead 证据，未直连） |
| [gitee.com/openharmony-sig/electron](https://gitee.com/openharmony-sig/electron) | ecosystem | Electron OHOS 运行时与构建门槛 | 条目级（Lead 证据；作者只见搜索摘要） |
| [gitee.com/openharmony-sig/aki](https://gitee.com/openharmony-sig/aki) | ecosystem | C++ ↔ ArkTS 绑定底座（API >= 15、零第三方依赖） | 条目级（搜索摘要；未读 README 全文） |
| [npm: @henan4254/electron-arkts-bridge-kit](https://www.npmjs.com/package/@henan4254/electron-arkts-bridge-kit) | community | 桥接套件 0.1.2 / OHPM 0.1.1、一行 init | 条目级（Lead 证据；npm registry 直连被 SSRF 拦截） |
| [页面内调用应用侧方法](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/web-in-page-app-function-invoking) / [NDK JSBridge](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/arkweb-ndk-jsbridge) / [WebviewController](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/arkts-basic-components-web-webcontroller) | official | ArkWeb JSBridge 接口与 deprecated 关系 | 官方文档条目（经华为知识库检索取得，未打开整页） |

## 9. 变更边界

- 本文件是本卡唯一新增文件；未改任何其它文件、未执行 git 写操作。
- 新增路线、改十项骨架、改退出码语义，都要先改 §2/§3 再改 §5，避免路线表与规则脱节。
- 与契约（[docs/contracts/](../../docs/contracts/)、[contracts/](contracts/)）冲突时以契约为准，并在 §7.2 登记；不得静默改契约或本表之一。