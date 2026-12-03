# ArkUI Kit · Material 3（第一版，可运行最小闭环）

本目录是 **UI 模板包**：把 Material 3 的 token、主题与六个基础组件做成可直接复制进鸿蒙工程的 ArkTS 源。
目标不是做完整组件库，而是给出「token → 主题 → 组件 → 演示页」一条能跑通、能对拍、能按同一套纪律扩件的闭环。

- 只读知识目录：不会被 `apk2hap` 的任何命令改写。
- 零第三方依赖：只用 ArkUI 内置能力与 `.ets` 源码，不新增 npm 依赖。
- 目标 API：HarmonyOS NEXT（API 12+）Stage 模型；`targetSdkVersion` 建议 5.0.0(12) 及以上。

## 1 目录结构

```text
templates/arkui-kit/
  tokens/md3.tokens.json      # 唯一数值源：颜色/圆角/间距/字号/阴影/动效
  theme/AppTheme.ets          # token 的只读 ArkTS 映射 + 主题切换（light/dark/system）
  components/Button.ets       # Md3Button    filled/tonal/text/outlined + loading/disabled
  components/Card.ets         # Md3Card      filled/elevated/outlined + selected
  components/ListItem.ets     # Md3ListItem  标题/副标题/尾部/箭头/分隔线/点击
  components/TopBar.ets       # Md3TopBar    标题 + 返回 + 动作位（@BuilderParam）
  components/EmptyState.ets   # Md3EmptyState 空状态 + 可选动作
  components/Loading.ets      # Md3Loading   spinner / skeleton / inline
  demo/KitDemo.ets            # 六组件一屏的视觉对照页（快照基准）
  README.md                   # 本文件
```

## 2 接入步骤

1. **复制**：把 `tokens/`、`theme/`、`components/` 三个目录整体拷到工程的 `entry/src/main/ets/kit/`（保持相对层级，组件里的 `../theme/AppTheme` 才不会断）。
2. **依赖主题**：页面/组件里 `import { AppTheme, Md3ThemeMode } from '../kit/theme/AppTheme';`，颜色圆角字号一律取 `AppTheme.*`，不要写回字面量。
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
| `AppTheme.color` | `Md3ColorScheme` | 当前一套颜色（`primary/onPrimary/surface/…` 24 项） |
| `AppTheme.radius` | `Md3Radius` | `none/xs/sm/md/lg/xl/full` |
| `AppTheme.spacing` | `Md3Spacing` | `xs/sm/md/lg/xl/xxl` = 4/8/12/16/24/32 |
| `AppTheme.typography` | `Md3Typography` | 五档字号，每档 `{size, lineHeight, weight}` |
| `AppTheme.elevation` | `Md3Elevation` | `level1/2/3` = `{radius, offsetY, color}` |
| `AppTheme.motion` | `Md3Motion` | `instant/short/medium`（120/180/240ms）+ 三条 `curves` |
| `AppTheme.isDark` | `boolean` | 当前是否深色（System 模式看 `md3.systemDark`） |
| `AppTheme.setMode / setSystemDark / setReduceMotion` | 方法 | 唯一的写入口：切主题、同步系统色、减少动效 |
| `AppTheme.motionDuration(ms)` | `number` | 动效时长包装：`reduceMotion` 时返回 0 |

写入口只有三个，getter 全部无副作用；组件里不要直接读 `AppStorage` 的 `md3.*`，用上面的只读面。

## 4 Token 表

### 4.1 颜色（`color.light` / `color.dark` 两套同构，25 项，含 `scrim`/`transparent`）

| token | light | dark | 用途 |
|---|---|---|---|
| `primary` | #6750A4 | #D0BCFF | 主按钮、选中指示 |
| `onPrimary` | #FFFFFF | #381E72 | 主色上的文字 |
| `primaryContainer` | #EADDFF | #4F378B | 主色容器（tonal 高亮） |
| `onPrimaryContainer` | #21005D | #EADDFF | 主色容器上的文字 |
| `secondary` | #625B71 | #CCC2DC | 次级强调 |
| `onSecondary` | #FFFFFF | #332D41 | 次级强调上的文字 |
| `secondaryContainer` | #E8DEF8 | #4A4458 | 卡片选中、tonal 按钮 |
| `onSecondaryContainer` | #1D192B | #E8DEF8 | 容器上的文字 |
| `tertiary` | #7D5260 | #EFB8C8 | 第三强调（少量使用） |
| `onTertiary` | #FFFFFF | #492532 | 第三强调上的文字 |
| `tertiaryContainer` | #FFD8E4 | #633B48 | 第三容器 |
| `onTertiaryContainer` | #31111D | #FFD8E4 | 第三容器上的文字 |
| `surface` | #FFFBFE | #1C1B1F | 页面底色 |
| `onSurface` | #1C1B1F | #E6E1E5 | 主文字 |
| `surfaceVariant` | #E7E0EC | #49454F | 骨架块、次级底 |
| `onSurfaceVariant` | #49454F | #CAC4D0 | 次级文字 |
| `surfaceContainer` | #F3EDF7 | #211F26 | 卡片/列表底 |
| `outline` | #79747E | #938F99 | 描边按钮、输入框边 |
| `outlineVariant` | #CAC4D0 | #49454F | 分隔线、弱描边 |
| `error` | #B3261E | #F2B8B5 | 错误 |
| `onError` | #FFFFFF | #601410 | 错误上的文字 |
| `errorContainer` | #F9DEDC | #8C1D18 | 错误容器 |
| `onErrorContainer` | #410E0B | #F9DEDC | 错误容器上的文字 |
| `scrim` / `transparent` | #000000 / #00000000 | 同左 | 遮罩 / 透明占位 |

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
| prop 名与 ArkUI 内置属性同名 | 全部组件 | `enabled` 会被识别为 `(value:boolean)=>CommonAttribute`、`onClick` 与 `CustomComponent` 内置事件同名，实测直接编译失败；组件 prop 必须避开内置属性名（已改 `isEnabled` / `onItemTap`） |
| `animateTo` 的 `playMode` / `iterations` | Loading | API 12 均支持；若目标工程最低 API < 11，需退化为单次动画 |
| `strokeDashArray` 数值数组 | Loading | `Circle` 形状属性；若某版本不支持，改为两个 `Path` 或纯 `LoadingProgress` |
| `ConfigurationConstant` 与 `getConfigurationSync` | README 片段（宿主侧） | 需要 API 12；低版本用 `resourceManager.getConfiguration()`（异步）替代 |
| 文本字形 `←` / `›` / `◌` | TopBar/ListItem/EmptyState | 为避免系统资源名跨版本差异，先用文本字形；生产建议换 `SymbolGlyph($r('sys.symbol.*'))`，换的时候只改这三个文件 |

本地验证口径：本目录是只读模板，不含构建脚本；把三目录拷进真实工程后跑 `hvigor assembleHap`（或 `apk2hap lint-arkts`）才算编译验证。

复现方式：把 `theme/`、`components/` 拷到 `entry/src/main/ets/`，`demo/KitDemo.ets` 改名放到 `pages/Index.ets`（`@Entry` 保留），配置 `compileSdkVersion` 26.0.0 后执行上面的命令；预期 `BUILD SUCCESSFUL` 且 `ArkTS:ERROR` 为 0。

注意：`HVIGOR_USER_HOME` 要指到工作区内（如 `$PWD/.hvigor-home`），`JAVA_HOME` 用 JDK 17；`/usr/bin/hvigorw` 会联网自举 pnpm，离线环境不要用。
