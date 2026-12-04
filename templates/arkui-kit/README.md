# ArkUI Kit · Material 3（第一版，可运行最小闭环）

本目录是 **UI 模板包**：把 Material 3 的 token、主题与六个基础组件做成可直接复制进鸿蒙工程的 ArkTS 源。
目标不是做完整组件库，而是给出「token → 主题 → 组件 → 演示页」一条能跑通、能对拍、能按同一套纪律扩件的闭环。

- 只读知识目录：不会被 `apk2hap` 的任何命令改写。
- 零第三方依赖：只用 ArkUI 内置能力与 `.ets` 源码，不新增 npm 依赖。
- 目标 API：HarmonyOS NEXT（API 12+）Stage 模型；`targetSdkVersion` 建议 5.0.0(12) 及以上。

## 1 目录结构

```text
templates/arkui-kit/
  tokens/md3.tokens.json      # 唯一数值源：颜色/圆角/间距/字号/阴影/动效/材质
  theme/AppTheme.ets          # token 的只读 ArkTS 映射 + 主题切换（light/dark/system）
  theme/AppMaterial.ets       # HarmonyOS 7 系统材质与光感封装
  atoms/                      # 原子（7）：Button/Text/Icon/Badge/Divider/Spinner/SkeletonBar
  molecules/                  # 分子（6）：ListItem/EmptyState/SearchField/CardHeader/FormField/SegmentedControl
  organisms/                  # 有机体（6）：TopBar/Card/SectionList/Tabs/BottomSheet/Dialog
  demo/KitDemo.ets            # 三节展示页：ATOMS / MOLECULES / ORGANISMS（快照基准）
  ATOMIC.md                   # 分层定义、依赖方向、组件表与波次计划
  README.md                   # 本文件
```

## 2 接入步骤

1. **复制**：把 `tokens/`、`theme/`、`atoms/`、`molecules/`、`organisms/` 五个目录整体拷到工程的 `entry/src/main/ets/kit/`（保持相对层级，组件里的 `../theme/AppTheme` 才不会断）。
2. **依赖主题**：页面/组件里 `import { AppTheme, Md3ThemeMode } from '../kit/theme/AppTheme';`，颜色圆角字号一律取 `AppTheme.*`，不要写回字面量。组件按层 import：`../kit/atoms/Button`、`../kit/molecules/ListItem`、`../kit/organisms/Card`；反向 import 会被守卫测试判红。
3. **切换主题**（只改一处）：
   ```ts
   AppTheme.setMode(Md3ThemeMode.Light);   // 或 Dark / System
   ```
   组件通过 `@StorageProp('md3.revision')` 订阅版本号，切换后自动重建并重取颜色；宿主不需要逐组件下发。
4. **同步系统深色**（System 模式用），在 EntryAbility/页面 `onConfigurationUpdate` 里：
   ```ts
   const cfg = getContext(this).resourceManager.getConfigurationSync();
   AppTheme.setSystemDark(cfg.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK);
   ```
   拿不到该 API 时保持默认（浅色），并在 README 里登记降级。
5. **演示页**：把 `demo/KitDemo.ets` 放到 `pages/`（或改它的 `@Entry` 位置），先在真机/模拟器上过一眼视觉，再谈业务接入。

## 3 主题 API（对外只读）

| 访问 | 类型 | 说明 |
|---|---|---|
| `AppTheme.color` | `Md3ColorScheme` | 当前一套颜色（49 项语义色，见 §4.1） |
| `AppTheme.radius` | `Md3Radius` | `none/xs/sm/md/lg/xl/full` |
| `AppTheme.spacing` | `Md3Spacing` | `xs/sm/md/lg/xl/xxl` = 4/8/12/16/24/32 |
| `AppTheme.typography` | `Md3Typography` | 五档字号，每档 `{size, lineHeight, weight}` |
| `AppTheme.elevation` | `Md3Elevation` | `level1/2/3` = `{radius, offsetY, color}` |
| `AppTheme.motion` | `Md3Motion` | `instant/short/medium`（120/180/240ms）+ 三条 `curves` |
| `AppTheme.isDark` | `boolean` | 当前是否深色（System 模式看 `md3.systemDark`） |
| `AppTheme.setMode / setSystemDark / setReduceMotion` | 方法 | 唯一的写入口：切主题、同步系统色、减少动效 |
| `AppTheme.scheme(revision)` | `Md3ColorScheme` | **组件内必用**：传入 `@StorageProp('md3.revision')` 的值再取色（建立重建依赖） |
| `AppTheme.motionDuration(ms)` | `number` | 动效时长包装：`reduceMotion` 时返回 0 |

写入口只有三个，getter 全部无副作用；组件里不要直接读 `AppStorage` 的 `md3.*`，用上面的只读面。

## 4 Token 表

### 4.1 颜色（`color.light` / `color.dark` 两套同构，49 项）

数值来源：`androidx.compose.material3` 的 `ColorLightTokens/ColorDarkTokens + PaletteTokens`（androidx-main，2026-12-04 核对），即 M3 baseline ColorScheme 的 47 个语义色；`shadow` / `transparent` 是本模板的本地扩展。2026-12-04 之前的旧表是 M3 2021 基线的 25 色，已按新基线整体替换（例如 `surface` 由 #FFFBFE 变为 #FEF7FF、dark `surface` 由 #1C1B1F 变为 #141218）。

注意：`surfaceVariant` 在新基线里仍然存在但已被 `surfaceContainer*` 取代，组件里的骨架块/次级底应优先用 `surfaceContainerHigh` 等层级色。

| token | light | dark | 用途 |
|---|---|---|---|
| `primary` | #6750A4 | #D0BCFF | 主按钮、选中指示 |
| `onPrimary` | #FFFFFF | #381E72 | 主色上的文字 |
| `primaryContainer` | #EADDFF | #4F378B | 主色容器（tonal 高亮） |
| `onPrimaryContainer` | #21005D | #EADDFF | 主色容器上的文字 |
| `inversePrimary` | #D0BCFF | #6750A4 | 反色主色 |
| `secondary` | #625B71 | #CCC2DC | 次级强调 |
| `onSecondary` | #FFFFFF | #332D41 | 次级强调上的文字 |
| `secondaryContainer` | #E8DEF8 | #4A4458 | 卡片选中、tonal 按钮 |
| `onSecondaryContainer` | #1D192B | #E8DEF8 | 容器上的文字 |
| `tertiary` | #7D5260 | #EFB8C8 | 第三强调（少量使用） |
| `onTertiary` | #FFFFFF | #492532 | 第三强调上的文字 |
| `tertiaryContainer` | #FFD8E4 | #633B48 | 第三容器 |
| `onTertiaryContainer` | #31111D | #FFD8E4 | 第三容器上的文字 |
| `error` | #B3261E | #F2B8B5 | 错误 |
| `onError` | #FFFFFF | #601410 | 错误上的文字 |
| `errorContainer` | #F9DEDC | #8C1D18 | 错误容器 |
| `onErrorContainer` | #410E0B | #F9DEDC | 错误容器上的文字 |
| `background` | #FEF7FF | #141218 | 应用底层背景（API 12+ 推荐用 surface） |
| `onBackground` | #1D1B20 | #E6E0E9 | 背景上的文字 |
| `surface` | #FEF7FF | #141218 | 页面底色 |
| `onSurface` | #1D1B20 | #E6E0E9 | 主文字 |
| `surfaceVariant` | #E7E0EC | #49454F | 骨架块、次级底（M3 已弃用，保留兼容） |
| `onSurfaceVariant` | #49454F | #CAC4D0 | 次级文字 |
| `surfaceDim` | #DED8E1 | #141218 | 暗层级底（层次区分） |
| `surfaceBright` | #FEF7FF | #3B383E | 亮层级底 |
| `surfaceContainerLowest` | #FFFFFF | #0F0D13 | 容器层级 0（最高浮起反差） |
| `surfaceContainerLow` | #F7F2FA | #1D1B20 | 容器层级 1 |
| `surfaceContainer` | #F3EDF7 | #211F26 | 卡片/列表底（层级 2） |
| `surfaceContainerHigh` | #ECE6F0 | #2B2930 | 容器层级 3 |
| `surfaceContainerHighest` | #E6E0E9 | #36343B | 容器层级 4（最贴底） |
| `inverseSurface` | #322F35 | #E6E0E9 | 反色浮层（snackbar） |
| `inverseOnSurface` | #F5EFF7 | #322F35 | 反色浮层文字 |
| `outline` | #79747E | #938F99 | 描边按钮、输入框边 |
| `outlineVariant` | #CAC4D0 | #49454F | 分隔线、弱描边 |
| `primaryFixed` | #EADDFF | #EADDFF | 固定主色（不随深浅变化） |
| `primaryFixedDim` | #D0BCFF | #D0BCFF | 固定主色-暗调 |
| `onPrimaryFixed` | #21005D | #21005D | 固定主色文字 |
| `onPrimaryFixedVariant` | #4F378B | #4F378B | 固定主色次级文字 |
| `secondaryFixed` | #E8DEF8 | #E8DEF8 | 固定次级色 |
| `secondaryFixedDim` | #CCC2DC | #CCC2DC | 固定次级色-暗调 |
| `onSecondaryFixed` | #1D192B | #1D192B | 固定次级色文字 |
| `onSecondaryFixedVariant` | #4A4458 | #4A4458 | 固定次级色次级文字 |
| `tertiaryFixed` | #FFD8E4 | #FFD8E4 | 固定第三色 |
| `tertiaryFixedDim` | #EFB8C8 | #EFB8C8 | 固定第三色-暗调 |
| `onTertiaryFixed` | #31111D | #31111D | 固定第三色文字 |
| `onTertiaryFixedVariant` | #633B48 | #633B48 | 固定第三色次级文字 |
| `scrim` | #000000 | #000000 | 遮罩 |
| `shadow` | #000000 | #000000 | 阴影（本地扩展） |
| `transparent` | #00000000 | #00000000 | 透明占位（本地扩展） |

### 4.2 圆角 `radius`

| none | xs | sm | md | lg | xl | full |
|---|---|---|---|---|---|---|
| 0 | 4 | 8 | 12 | 16 | 28 | 9999 |

### 4.3 间距 `spacing`（4 的倍数）

| xs | sm | md | lg | xl | xxl |
|---|---|---|---|---|---|
| 4 | 8 | 12 | 16 | 24 | 32 |

### 4.4 字号 `typography`（五档，含行高与字重）

| token | size | lineHeight | weight | 典型用途 |
|---|---|---|---|---|
| `labelSmall` | 11 | 16 | 500 | 按钮文字、辅助说明、分组标题 |
| `bodyMedium` | 14 | 20 | 400 | 正文 |
| `titleMedium` | 16 | 24 | 500 | 卡片标题、空状态标题 |
| `titleLarge` | 22 | 28 | 400 | 顶栏标题 |
| `headlineSmall` | 24 | 32 | 400 | 大标题、空状态图形字 |

### 4.5 阴影 `elevation`

| token | radius | offsetY | color | 用途 |
|---|---|---|---|---|
| `level1` | 3 | 1 | #1F000000 | 静置卡片（几乎不可见，只做层次） |
| `level2` | 6 | 2 | #24000000 | elevated 卡片、滚动后的顶栏 |
| `level3` | 12 | 4 | #33000000 | 浮层/对话框（本批未用，留给下一批） |

### 4.6 动效 `motion`

| token | 值 | 用途 |
|---|---|---|
| `instant` | 120ms | 按压反馈（按钮、列表项） |
| `short` | 180ms | 卡片点击反馈 |
| `medium` | 240ms | 状态切换基准；Loading 循环取它的整数倍 |
| `curves.standard` | easeInOut | 默认进出 |
| `curves.decelerate` | easeOut | 松手回落 |
| `curves.accelerate` | easeIn | 退出/收起 |

## 5 组件 API

所有组件：props 带默认值、事件用回调（`onTap/onItemTap/onBack/onAction`）、不出现字面量颜色/圆角/字号。

### 5.1 Md3Button（`components/Button.ets`）

| prop | 类型 | 默认 | 说明 |
|---|---|---|---|
| `label` | string | `''` | 按钮文字 |
| `variant` | Md3ButtonVariant | Filled | Filled / Tonal / Outlined / Text |
| `isEnabled` | boolean | true | 禁用态（半透明、不响应） |
| `loading` | boolean | false | 加载态（左侧转圈、不响应点击） |
| `fullWidth` | boolean | false | 撑满父宽（minWidth 100%） |
| `onTap` | `() => void` | 空回调 | 点击回调（禁用/加载时不触发） |

### 5.2 Md3Card（`components/Card.ets`）

| prop | 类型 | 默认 | 说明 |
|---|---|---|---|
| `variant` | Md3CardVariant | Filled | Filled / Elevated / Outlined |
| `isEnabled` | boolean | true | 禁用态 |
| `selected` | boolean | false | 选中态（secondaryContainer 底） |
| `content` | `@BuilderParam` | 空 | 卡片内容 |
| `onTap` | `() => void` | 空回调 | 点击回调 |

### 5.3 Md3ListItem（`components/ListItem.ets`）

| prop | 类型 | 默认 | 说明 |
|---|---|---|---|
| `title` / `subtitle` | string | `''` | 主标题 / 副标题（空串不占位） |
| `trailing` | string | `''` | 尾部文字 |
| `showChevron` | boolean | true | 是否显示右侧箭头 |
| `showDivider` | boolean | true | 底部是否画分隔线 |
| `isEnabled` / `selected` | boolean | true / false | 禁用态 / 选中态 |
| `onItemTap` | `() => void` | 空回调 | 点击回调 |

### 5.4 Md3TopBar（`components/TopBar.ets`）

| prop | 类型 | 默认 | 说明 |
|---|---|---|---|
| `title` | string | `''` | 标题 |
| `showBack` | boolean | true | 是否显示返回 |
| `backEnabled` | boolean | true | 返回是否可点 |
| `elevated` | boolean | false | 滚动后抬升（level2 阴影） |
| `busy` | boolean | false | 动作位显示转圈（替代 actions） |
| `onBack` | `() => void` | 空回调 | 返回回调 |
| `actions` | `@BuilderParam` | 空 | 右侧动作位 |

### 5.5 Md3EmptyState（`components/EmptyState.ets`）

| prop | 类型 | 默认 | 说明 |
|---|---|---|---|
| `title` / `description` | string | `''` | 标题 / 说明（空串不占位） |
| `iconText` | string | `'◌'` | 图形字（生产可替换为 SymbolGlyph） |
| `actionLabel` | string | `''` | 有值时显示 Tonal 按钮 |
| `compact` | boolean | false | 紧凑内边距 |
| `isEnabled` | boolean | true | 禁用态（整体变淡） |
| `onAction` | `() => void` | 空回调 | 动作按钮回调 |

### 5.6 Md3Loading（`components/Loading.ets`）

| prop | 类型 | 默认 | 说明 |
|---|---|---|---|
| `mode` | Md3LoadingMode | Spinner | Spinner / Skeleton / Inline |
| `label` | string | `''` | 图下说明文字 |
| `isEnabled` | boolean | true | 禁用态（变淡、不启动动画） |

## 6 四态矩阵

| 组件 | normal | pressed | disabled | 第四态 |
|---|---|---|---|---|
| Md3Button | 默认 | 按压缩放 0.98 + 透明度 | `isEnabled:false`（0.5） | `loading:true`（转圈、不响应） |
| Md3Card | 默认 | 按压 0.99 缩放 | `isEnabled:false` | `selected:true`（secondaryContainer 底） |
| Md3ListItem | 默认 | 底色 surfaceVariant | `isEnabled:false` | `selected:true`（与 pressed 同底但常驻） |
| Md3TopBar | 默认 | 返回健按下 | `backEnabled:false`（返回变淡） | `elevated:true`（level2 阴影） |
| Md3EmptyState | 默认 | —（无交互） | `isEnabled:false` | `compact:true` / `actionLabel` 非空 |
| Md3Loading | spinner | — | `isEnabled:false` | skeleton / inline |

## 7 动效与「减少动效」

- 按压反馈：`this.getUIContext().animateTo(...)` + `AppTheme.motionDuration(...)`，时长取 `instant/short`，曲线取 `motion.curves`（全局 `animateTo` 在 SDK 26 已标弃用，用 `UIContext` 版本，避免每条按压多一条 WARN）。
- Loading：spinner 旋转用 `this.getUIContext().animateTo({iterations:-1, curve: Curve.Linear})`，周期 `motion.medium * 3`；骨架屏呼吸用 `playMode: PlayMode.Alternate`，周期 `motion.medium * 4`。两者都不写死毫秒字面量。
- **减少动效**：本批实现为「宿主可注入的开关」`AppTheme.setReduceMotion(true)`，打开后 `motionDuration()` 一律返回 0，组件跳过动画启动（见 `Loading.aboutToAppear` 的提前返回）。
  - **未接系统开关的原因（降级说明）**：API 12 的公共 ArkTS 面没有可靠的「移除动画/动画缩放」读取接口（`@ohos.accessibility` 提供的是屏幕朗读等能力，不含动画缩放；`@ohos.settings` 的动画缩放键非公开契约）。因此在「按系统开关」这一步降级为显式开关 + 常量 0，等平台给出稳定 API 后再补读取；接法在 `AppTheme.setReduceMotion` 一处。
  - 降级后行为：无缩放、无旋转、无呼吸，但状态切换立即生效，视觉层级不变。

## 8 新增组件必须遵守的三条

1. **只认 token**：颜色/圆角/间距/字号/阴影/动效只能从 `AppTheme.*` 取；文件里出现 `#RRGGBB`、裸圆角数字、裸 `fontSize` 数字即视为不合规（review 用 grep 卡）。
2. **无业务耦合**：组件只接收值 + 回调，不 import 数据层、不读写全局状态、不发网络请求；业务文案一律由调用方传入。
3. **四态齐全**：每个交互组件必须覆盖 normal / pressed / disabled + 一个自身状态（loading 或 selected），并在 §6 的四态矩阵里登记；缺态视为未完成。

**补充（2026-12-04 真机踩坑，主题响应式）**：`@StorageProp('md3.revision')` 只有被 build **真正读取**时才会触发重建。用静态 getter（`AppTheme.color.primary`）取色不会建立依赖——真机上点击 Dark 后状态已变（`isDark=true`）、个别元素重取到深色，但页面整体保持浅色。做法：组件内统一 `this.colors()`（`AppTheme.scheme(this.kitThemeRevision)`）取色；`@Builder` 里既不能调 `this.colors()`（this 绑定不可靠），也不能靠静态 getter 刷新，故把颜色/文案作为参数传入，或让 builder 内只放「自带 @StorageProp 的子组件」。另：`AppTheme` 模块加载时会预建 `md3.themeMode` / `md3.revision` 两个 AppStorage 键，删掉会退回「订阅不上」的老毛病。

**补充（2026-12-03 真机踩坑）**：`@Builder` 方法体内的 `this` 绑定不可靠——**不要在里面调用成员方法**（`this.toggleTheme()` 实测解析成 `undefined`，点击即抛 `TypeError` 把进程带崩），也不要写 `this.field = …`。要改状态就把动作内联成模块级调用（`AppTheme.setMode` / `AppStorage.setOrCreate`），或把回调作为参数传进 `@Builder`；成员字段只读可以照常用。

## 9 编译验证与剩余风险（DevEco SDK 26.0.0 实测）

实测命令（在骨架工程的 `entry/src/main/ets/` 放入 `theme/`、`components/`、`pages/Index.ets` 后）：

```bash
hvigorw --mode module -p product=default -p buildMode=debug assembleHap --no-daemon
```

结果：`BUILD SUCCESSFUL`、`ArkTS:ERROR` 0 条、`ArkTS:WARN` 1 条（来自骨架自带 `EntryAbility.ets`，与模板无关）。修复前基线为 `COMPILE RESULT:FAIL {ERROR:13 WARN:9}`；编译器只在失败时打印 `COMPILE RESULT` 汇总行，成功时以 `BUILD SUCCESSFUL` + 0 条 `ArkTS:ERROR` 为准。

| 风险 | 位置 | 说明与规避 |
|---|---|---|
| `@StorageProp` 订阅键是字面量 | 六个组件 | 装饰器只接受字符串字面量，键 `'md3.revision'` 在组件里重复出现；改键要同时改 `AppTheme.revisionKey` 与全部组件 |
| 自定义组件上挂 `.onTouch/.onClick` 的状态写法 | Button/Card/ListItem | 用「根容器承接触摸 + `getUIContext().animateTo` 改 `@State`」而非 `stateStyles`，避免不同 API 版本对自定义组件 `stateStyles` 支持差异（已实测通过） |
| ~~三元表达式里的对象字面量~~（已实测通过） | Button/Card/TopBar | SDK 26 下 `.border(cond ? {width,color} : {width,color})` 按 `BorderOptions` 上下文推断通过，无需拆写 |
| ~~`.shadow()` 传自定义接口对象~~（已实测通过） | Card/TopBar | 按字段展开 `{radius,color,offsetY}` 后由 `ShadowOptions` 上下文推断，SDK 26 编译通过 |
| ~~`@Builder` 内调用成员方法~~（已修复，真机验证） | demo/Loading | `this.toggleTheme()` 在 @Builder 里解析成 undefined → 点击 Dark 抛 TypeError；改为内联模块级调用，`Loading` 的 `this.rowWidth(index)` 改成字段数组下标 |
| 主题切换后颜色不刷新 | 全部组件 + demo | 静态 `AppTheme.color` 不产生重建依赖；必须经 `this.colors()` 读 `@StorageProp` 版本号，@Builder 内改为参数传入或子组件承载（已真机验证：切 Dark 后页面变 #141218） |
| prop 名与 ArkUI 内置属性同名 | 全部组件 | `enabled` 会被识别为 `(value:boolean)=>CommonAttribute`、`onClick` 与 `CustomComponent` 内置事件同名，实测直接编译失败；组件 prop 必须避开内置属性名（已改 `isEnabled` / `onItemTap`） |
| `animateTo` 的 `playMode` / `iterations` | Loading | API 12 均支持；若目标工程最低 API < 11，需退化为单次动画 |
| `strokeDashArray` 数值数组 | Loading | `Circle` 形状属性；若某版本不支持，改为两个 `Path` 或纯 `LoadingProgress` |
| `ConfigurationConstant` 与 `getConfigurationSync` | README 片段（宿主侧） | 需要 API 12；低版本用 `resourceManager.getConfiguration()`（异步）替代 |
| 文本字形 `←` / `›` / `◌` | TopBar/ListItem/EmptyState | 为避免系统资源名跨版本差异，先用文本字形；生产建议换 `SymbolGlyph($r('sys.symbol.*'))`，换的时候只改这三个文件 |

本地验证口径：本目录是只读模板，不含构建脚本；把三目录拷进真实工程后跑 `hvigor assembleHap`（或 `apk2hap lint-arkts`）才算编译验证。

## 10 系统材质与光感（HarmonyOS 7 / API 26）

`theme/AppMaterial.ets` 把 `@ohos.arkui.uiMaterial`（起始 26.0.0，Stage 模型）包成三行对外 API：

```ts
AppMaterial.supported(): boolean                          // 设备是否支持沉浸材质
AppMaterial.level(): uiMaterial.MaterialLevel             // EXQUISITE(0) / GENTLE(1) / SMOOTH(2)
AppMaterial.resolve(role: MaterialRole, interactive: boolean): uiMaterial.Material | undefined
```

用法：

```ts
import { AppMaterial, MaterialRole } from '../kit/theme/AppMaterial';

Md3Card({ material: MaterialRole.Thick, content: this.body });   // 组件内部 .systemMaterial(AppMaterial.resolve(...))
Text('supported=' + AppMaterial.supported() + ' level=' + AppMaterial.level())
```

### 10.1 角色映射（tokens/md3.tokens.json → material.roles）

| 角色 | ImmersiveStyle | 典型用途 |
|---|---|---|
| surface | REGULAR | 常规卡片、顶栏 |
| raised | THICK | 抬升卡片、浮层容器 |
| overlay | THIN | 覆盖层、菜单 |
| sheet | THICK | 半模态/抽屉 |
| subtle | ULTRA_THIN | 空状态等轻量容器 |
| none | Material.empty | 组件级关闭材质 |

`material.lightEffect.color` = `#66FFFFFF`：interactive 材质的光感反馈色（Md3Card / Md3ListItem 默认开）。

### 10.2 降级规则

- `AppMaterial.supported() === false`：`resolve()` 返回 `undefined`，组件**不挂材质**，继续用 token 背景/描边/阴影（组件里 `materialOn()` 就是这个判据）。
- 设备算力档位由系统决定：高/中算力（EXQUISITE/GENTLE）走 `materialFilter + shadow`；低算力（SMOOTH）改走 `backgroundColor / borderColor / borderWidth / shadow`。两种档位都不要**同时**硬设 `backgroundColor` 与 `systemMaterial`，组件已按 `materialOn()` 分支：材质生效 → 背景透明且不画 token 描边；未生效 → 原 token 外观。
- `colorInvert` 恒为 `false`：它只对 `$r('sys.color.*')` 这类特殊资源生效，我们的 token 是字面色（`#RRGGBB`），开了既无效果又会误导，所以固定关闭。
- 材质只在组件层级生效；Button / Loading 不加材质（按钮材质会干扰按压态与 loading 反馈）。
- 性能：`resolve()` 按 `(role, interactive)` 缓存 `Material` 实例，`supported()` / `level()` 同样缓存，禁止在 `build()` 里 `new uiMaterial.ImmersiveMaterial(...)`。

### 10.3 材质上的文字必须测对比度

材质会把背后内容模糊后透上来，文字对比度不再由 token 保证，**必须实测**，不能靠肉眼「看着更清楚」：

1. 真机截图后用取色工具取两个像素：文字笔画实心处、紧邻的背景（不要取到阴影/圆角抗锯齿）。
2. 按 WCAG 相对亮度算对比度：`L = 0.2126R + 0.7152G + 0.0722B`（RGB 先做 sRGB 线性化：`c ≤ 0.03928 ? c/12.92 : ((c+0.055)/1.055)^2.4`），`ratio = (L_亮 + 0.05) / (L_暗 + 0.05)`。
3. 门槛：正文 ≥ 4.5:1，大字号（≥ 18.66px 粗体或 ≥ 24px）≥ 3:1。
4. 达不到时按顺序试：先换更厚的材质档（THIN → REGULAR → THICK）、再用 `ImmersiveOptions.materialColor` 赋一个**带 alpha** 的颜色（纯不透明色会盖住滤镜，失去材质意义），最后才考虑改渐变/背景；**不要给文字加描边**糊弄。

本轮实测（MATERIAL 三档卡，浅/深各一）：见 README 附表或回报；不达标项按上面的顺序调整后再测一次。

### 10.4 demo 对照

`demo/KitDemo.ets` 的 `MATERIAL` 一节：同一张卡片分别用 REGULAR / THICK / ULTRA_THIN，并在标题下打印 `supported=<true|false> level=<0|1|2>`，不支持时也能看到降级后的 token 外观。

复现方式：把 `theme/`、`components/` 拷到 `entry/src/main/ets/`，`demo/KitDemo.ets` 改名放到 `pages/Index.ets`（`@Entry` 保留），配置 `compileSdkVersion` 26.0.0 后执行上面的命令；预期 `BUILD SUCCESSFUL` 且 `ArkTS:ERROR` 为 0。

注意：`HVIGOR_USER_HOME` 要指到工作区内（如 `$PWD/.hvigor-home`），`JAVA_HOME` 用 JDK 17；`/usr/bin/hvigorw` 会联网自举 pnpm，离线环境不要用。

## 12 鸿蒙系统能力示例（HARMONY 节）

demo 页第 4 节 HARMONY 展示 8 项系统能力（SymbolGlyph、bindSheet、bindContentCover、bindMenu、Navigation+NavDestination、SegmentButtonV2、Refresh、LazyForEach），源码在 `demo/HarmonyShowcase.ets`。
它们**不属于**原子/分子/有机体三层，也不参与依赖方向守卫；能力清单与「何时用系统、何时用自研」的取舍见 [HARMONY.md](./HARMONY.md)。
