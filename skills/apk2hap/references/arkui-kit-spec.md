# ArkUI 组件库规格（arkui-kit-spec）

对象：`templates/arkui-kit/`（**尚未落地**，本文件是设计与契约，不含 ArkTS 实现代码）。
口径：**风格 = token 表 + theme 映射表**，不是组件里的分支。第一套 token 值按 Material 3 取（M3 是默认值，不是硬编码），换风格只换 token 表，组件源码不动。
前提：决策 `D-20261203-01`（是否确认 Material 3）尚未答复，因此本文**不把任何 M3 专有视觉写进组件契约**，只写进 tokens；换肤成本 = 一张 token 映射表。

关系与优先级（冲突时左侧赢）：

1. `rules/ui-component-contracts.md` —— 组件级：单个 Compose 组件怎么重写成 ArkUI（八字段骨架，[ui-component-contracts.md:16-33](../../../rules/ui-component-contracts.md)）。
2. `rules/ui-arkui-patterns.md` —— 页面级：9 个实测模式怎么搭骨架（[ui-arkui-patterns.md:22-34](../../../rules/ui-arkui-patterns.md)）。
3. `rules/ui-props-mapping.md` —— 属性级：Compose 修饰符 → ArkUI 属性（[ui-props-mapping.md:5-20](../../../rules/ui-props-mapping.md)）。
4. 本文件 —— 目标侧库设计：tokens / theme / 15 个基础组件的对外契约 / 库的验收。

本文只做第 4 层；与前三份的冲突逐条裁决见 §7。**组件内的属性改写一律查第 3 份，本文不重抄属性表。**

---

## 1 分层与依赖方向

| 层 | 内容 | 建议路径（templates/arkui-kit/ 下） | 允许依赖 | 禁止依赖 |
|---|---|---|---|---|
| L0 tokens | 颜色/圆角/间距/字号/字重/阴影/动效时长与曲线/状态层 | `tokens/kit.tokens.json` + `resources/{base,dark}/element/{color,float,string}.json` | 无 | 禁止依赖 theme / components / patterns |
| L1 theme | light / dark 两套 token 取值映射；一组语义角色 → token 键 | `theme/light.json`、`theme/dark.json`、`theme/KitTheme.ets`（只是映射与 provider） | L0 | 禁止出现组件名、业务名 |
| L2 components | 15 个基础组件（§4） | `components/<Name>.ets` + `components/index.ets` | L0、L1 | 禁止引用 patterns；禁止反向引用宿主工程 |
| L3 patterns | 页面级组合（与 rules/ui-arkui-patterns.md 的 9 模式对齐，本文只给承载关系） | `patterns/*.ets` | L0、L1、L2 | 禁止被 L2 引用 |

依赖方向单一：`patterns → components → theme → tokens`，反向导入即违规。组件只认 token 语义键（`kit.color.primary`），不认具体色值、不认 M3 角色名之外的风格名词。

四条硬规则（对 L2/L3 全部生效，验收见 §8.3）：

- **H1 无字面量**：L2/L3 内不得出现颜色/尺寸/字号/时长/曲线字面量，只能引用 token（白名单见 §8.3）。
- **H2 无业务字段**：props 里不得出现数据模型、URL、路由名、埋点名、存储键；文案与图标由调用方以通用类型传入。
- **H3 无全局状态**：组件不写 AppStorage/Preferences/网络，不持有跨页状态；状态只能由 props 传入或用组件内部临时态（如按压、展开）。
- **H4 尺寸只走档位**：不提供任意像素入参；尺寸由 `size` 档位（sm/md/lg）决定，值来自 token。

**H1+H4 的直接后果**：调用方无法「传一个 13 号字」，只能选档位；需要新尺寸时改 tokens 而不是在页面里写数。

---

## 2 Tokens 草案（L0）

命名与资源键规则：token 逻辑名 `kit.<族>.<名>`，落到资源为 `$r('app.color.kit_<族>_<名>')` / `$r('app.float.kit_<族>_<名>')`；逻辑名与资源名一一对应，禁止一个 token 有多个资源别名。

### 2.1 颜色（语义角色，20 个）

角色表按 M3 角色集合裁剪（M3 颜色角色见 <https://m3.material.io/styles/color/roles>；本表只固定**角色名**，不固定色值）：

| 角色 | 用途 | light / dark |
|---|---|---|
| `primary` / `onPrimary` | 主行动、选中态 | 待生成 |
| `primaryContainer` / `onPrimaryContainer` | 弱主行动（tonal 按钮、选中卡片） | 待生成 |
| `secondary` / `onSecondary` | 次行动 | 待生成 |
| `tertiary` / `onTertiary` | 强调（Badge 等） | 待生成 |
| `error` / `onError` | 破坏性行动、错误 | 待生成 |
| `surface` / `onSurface` | 页面底、正文 | 待生成 |
| `surfaceVariant` / `onSurfaceVariant` | 次级容器、辅助文案 | 待生成 |
| `surfaceContainer` | 卡片、Sheet、Dialog 底 | 待生成 |
| `outline` / `outlineVariant` | 边框、分割线 | 待生成 |
| `inverseSurface` / `onInverseSurface` | Toast、反色提示 | 待生成 |
| `scrim` | 遮罩（Dialog/Sheet 背板） | 待生成 |

规则：

- 色值只在 `resources/base/element/color.json`（light）与 `resources/dark/element/color.json`（dark）出现，组件里只出现 `$r('app.color.kit_…')`。
- 对比度按 WCAG 2.1 AA：正文 ≥4.5:1，大字（≥18.66fp 粗体 / ≥24fp）与非文本 UI ≥3:1；两套主题各自成立，不靠「暗色下差不多」放过。
- 不新增「品牌色」「渐变」类 token：需要渐变时由调用方在容器上叠加，组件不内置。

### 2.2 圆角（shape）

| token | 值（vp） | 用途 |
|---|---|---|
| `shape.none` | 0 | 分割线、铺满容器 |
| `shape.xs` | 4 | Badge、标签 |
| `shape.sm` | 8 | 输入框、小卡片 |
| `shape.md` | 12 | 卡片、列表项容器 |
| `shape.lg` | 16 | Dialog、BottomSheet 顶部 |
| `shape.xl` | 28 | 大号 Sheet、悬浮面板 |
| `shape.full` | 999 | 按钮、Switch、Badge 胶囊 |

### 2.3 间距（4vp 栅格）

| token | 值（vp） | 用途 |
|---|---|---|
| `space.0` | 0 | 贴合 |
| `space.xs` | 4 | 图标与文字间距 |
| `space.sm` | 8 | 行内元素间距 |
| `space.md` | 12 | 卡片内段落间距 |
| `space.lg` | 16 | 卡片内边距、页面左右边距 |
| `space.xl` | 24 | 区块之间 |
| `space.2xl` | 32 | 页面大区块 |
| `space.3xl` | 48 | 空态上下留白 |

1vp 只用于 `size.stroke`（描边与分割线宽），不得当间距用。

不允许出现 `space.6`、`space.10` 这类离栅格值；既有 `rules/ui-arkui-patterns.md` 里 `padding(16.dp)`、`height(48.dp)`、`spacedBy(8.dp)`、`spacedBy(12.dp)` 分别对应 `space.lg`、`size.row.md`、`space.sm`、`space.md`（映射见 §7-⑥）。

### 2.4 字号与行高（fp，取 M3 type scale 的 size/line-height）

| token | size / lineHeight（fp） | 用途 |
|---|---|---|
| `type.display.lg` | 57 / 64 | 首页大标题（仅详情/空态页用） |
| `type.headline.sm` | 24 / 32 | 页面主标题 |
| `type.title.lg` | 22 / 28 | 卡片标题、TopBar 标题 |
| `type.title.md` | 16 / 24 | 列表主文案、设置项标题 |
| `type.title.sm` | 14 / 20 | 次级标题 |
| `type.body.lg` | 16 / 24 | 正文 |
| `type.body.md` | 14 / 20 | 次要正文、描述 |
| `type.body.sm` | 12 / 16 | 辅助说明、时间戳 |
| `type.label.lg` | 14 / 20 | 按钮、页签 |
| `type.label.sm` | 12 / 16 | Badge、角标 |

只保留上表 10 档；`display.md/sm`、`headline.md/lg` 暂不开放，需要时再加 token 并同步本表。字号必须走 fp 以跟随系统字体缩放（对应 `ui-props-mapping` 的 `sp→fp`，[ui-props-mapping.md:17](../../../rules/ui-props-mapping.md)），禁止 vp 写字号。

### 2.5 字重

| token | 值 | 用途 |
|---|---|---|
| `weight.regular` | 400 | 正文 |
| `weight.medium` | 500 | 按钮、列表主文案、页签选中 |
| `weight.semibold` | 600 | 卡片标题 |
| `weight.bold` | 700 | 页面大标题 |

只允许这 4 档；不开放 300（细体在低 DPI 设备上可读性差）与 800/900。

### 2.6 阴影与高度（elevation）

| token | 值（vp 模糊/位移） | 用途 |
|---|---|---|
| `elev.0` | 无阴影（仅描边） | 列表项、平铺容器 |
| `elev.1` | 1 / 1 | 卡片 hover/pressed 抬起 |
| `elev.2` | 3 / 2 | 悬浮按钮、Segmented 选中块 |
| `elev.3` | 6 / 3 | BottomSheet、Dialog |
| `elev.4` | 8 / 4 | 全屏 Sheet、菜单 |
| `elev.5` | 12 / 6 | 仅 Toast/浮层顶端 |

阴影含两段：`shadow`（颜色 + 模糊 + 位移）与 `tint`（暗色下用 surface 混合提升层次）。**M3 的 tint 只作为默认值**，换风格时可置空（见 §3 换肤）。

### 2.7 动效（时长与曲线）

| token | 值 | 用途 |
|---|---|---|
| `motion.duration.micro` | 120ms | 按压反馈、状态层淡入、Switch 滑块 |
| `motion.duration.short` | 180ms | Toast 进出、Badge 变化、Segmented 移动 |
| `motion.duration.medium` | 240ms | Dialog/BottomSheet 进出、Tab 切换、页面级转场 |
| `motion.curve.standard` | `cubic-bezier(0.2, 0, 0, 1)` | **唯一主曲线**，全部动效默认用它 |

只允许这 3 档时长 + 1 条曲线。**不得在组件里内联 `cubic-bezier(...)` 或 `duration: 200`**；确实需要弹性/强调曲线时，先加 `motion.curve.*` token 并改本节（单独立项），不许就地写。

### 2.8 状态层与禁用

| token | 值 | 用途 |
|---|---|---|
| `state.hover` | 0.08 | hover 叠加透明度 |
| `state.focus` | 0.12 | 焦点环/叠加 |
| `state.pressed` | 0.12 | 按压叠加 |
| `state.dragged` | 0.16 | 拖拽叠加 |
| `state.disabledContent` | 0.38 | 禁用态文字/图标透明度 |
| `state.disabledContainer` | 0.12 | 禁用态容器透明度 |

状态层实现为「叠一层 onColor、透明度取 token」，不得给组件单独写死 `opacity(0.5)` 之类的数。

### 2.9 尺寸档（供 §4 引用）

| token | 值（vp） | 用途 |
|---|---|---|
| `size.control.sm` | 32 | 小按钮、紧凑开关 |
| `size.control.md` | 40 | 标准按钮、输入框、Switch 轨道高 |
| `size.control.lg` | 48 | 主按钮、列表行最小触控高 |
| `size.row.md` | 48 | ListItem 行高（对应 patterns 的 `height(48.dp)`） |
| `size.touch.min` | 48 | 任何可点元素的最小触控区 |
| `size.icon.sm` | 16 | 行内图标 |
| `size.icon.md` | 24 | 标准图标 |
| `size.icon.lg` | 32 | 空态/大图标 |
| `size.bar` | 56 | TopBar 高 |
| `size.tab` | 48 | Tabs 条高 |
| `size.stroke` | 1 | 描边/分割线宽 |

---

## 3 Theme（light / dark，一处切换）

theme 只做一件事：把 §2 的 token 逻辑名映射到一套具体取值。两套，不多不少。

| 项 | 规定 |
|---|---|
| 组织 | `theme/light.json`、`theme/dark.json`，键集合必须完全相同（缺键 = 构建失败，不许回落到 light） |
| 切换点 | **唯一入口**：应用根节点包一次 `KitTheme`（provider），内部按当前 mode 选 light/dark；组件永远只读 token，不读系统色、不读 `colorMode` |
| mode 来源 | 两种：跟随系统（默认）/ 应用内显式选择（设置项写入 preferences 后由根节点传入）。组件层零分支 |
| 资源落地 | token → `resources/base/element/{color,float}.json`（light）与 `resources/dark/element/{color,float}.json`（dark）；文件名固定，便于同一套构建脚本处理 |
| 换风格（第二种风格） | 新增一套 token 映射文件 + 换 provider 的默认表；**不改 components/**。若必须改组件才能换风格，说明组件里漏了 token，按 H1 违规处理 |

实现注记（本文件不写实现，只记录核验要求）：provider 的具体 API（`WithTheme`、`AppStorage`/`@StorageLink`、`ColorMode` 枚举）以目标 API 版本的 SDK 实测为准，落地前先做一个「两主题切换」最小页验证；**未实测前不得在文档或注释里断言某 API 可用**（§9 TBD-2）。

gallery 页必须能一键切 light/dark，用作 §8.1 快照的两套主题来源。

---

## 4 组件清单与契约（15 个）

### 4.0 统一约定

- **props 记法**：`name: type = default`；默认值必须是 token 或字面枚举，禁止「调用方不传就塌」的可选结构。必填项在表内以 **粗体名字** 标记。
- **事件**：统一 `on<Verb>`，回调参数只给通用类型（string / number / enum / 用户回传的 opaque 值），不把内部对象暴露出去。事件必须可空且缺省不挂手势/不订阅。
- **状态**：固定四态子集 `normal / pressed / disabled / loading`；组件可按需裁掉 `loading`，但**不得自造第六种状态名**。
- **尺寸档**：`size: 'sm' | 'md' | 'lg' = 'md'`，值取 §2.9；不提供任意像素入参（H4）。
- **可访问性四基线**（每个组件都要过）：① 触控区 ≥ `size.touch.min`(48vp)，视觉尺寸可小、热区必须外扩；② 图标按钮/纯图标元素必须有 `accessibilityText`；③ 可交互元素可被读屏聚焦，顺序与视觉顺序一致；④ 文案走 fp 字号，支持系统字体放大到 200% 不截断（必要时两行）。
- **禁业务耦合**：props/事件里不得出现业务词汇（书、章节、收藏、播放、省电…）、路由名、埋点名、存储键、网络句柄；组件不得读写 AppStorage/Preferences/网络/文件；组件不得内置页面跳转。

### 4.1 Button（按钮）

| 字段 | 值 |
|---|---|
| props | `text: string = ''`；`icon?: ResourceStr`；`variant: 'filled' \| 'tonal' \| 'outlined' \| 'text' = 'filled'`；`size: 'sm' \| 'md' \| 'lg' = 'md'`；`loading: boolean = false`；`disabled: boolean = false`。`text` 与 `icon` 同时为空 → 渲染期 FAIL（不静默出空按钮） |
| 事件 | `onClick(): void`；`onLongPress?: () => void`（缺省不挂手势，避免抢占 onClick） |
| 状态 | normal / pressed（状态层 `state.pressed`，120ms）/ disabled（内容 0.38、容器 0.12，不派发事件）/ loading（保留原宽度，内置 16vp 转圈，不派发点击） |
| 尺寸档 | sm=`size.control.sm` / md=`size.control.md` / lg=`size.control.lg`；横向内边距 `space.md`/`space.lg`/`space.xl`；圆角 `shape.full` |
| 可访问性 | 触控区 ≥48（sm 档外扩）；`accessibilityText` 缺省取 `text`；disabled 仍要可被读屏说明原因（`accessibilityDescription`） |
| 禁业务耦合 | 不得内置图标语义（如自动加「收藏」星）、不得内含路由、不得按业务状态改变文案 |

### 4.2 Card（卡片容器）

| 字段 | 值 |
|---|---|
| props | `elevation: 0 \| 1 \| 2 \| 3 = 1`；`shape: 'md' \| 'lg' = 'md'`；`padding: 'none' \| 'sm' \| 'md' \| 'lg' = 'lg'`；`clickable: boolean = false`；`selected: boolean = false`；内容由尾随 `@Builder` 槽注入（**内容不通过 props 传**） |
| 事件 | `onClick?: () => void`；`onLongPress?: () => void`（仅 `clickable=true` 生效） |
| 状态 | normal / pressed（叠加 `state.pressed`）/ disabled（`clickable=false` 且 `disabled=true` 时降透明）/ selected（描边 `primary` 1vp 或容器换 `primaryContainer`） |
| 尺寸档 | 宽度由父容器决定（`'100%'`），不设档位；内边距走 `space` 档；圆角 `shape.md`/`shape.lg` |
| 可访问性 | `clickable=true` 时整卡为单一焦点，`accessibilityGroup(true)` 合并内部文本；`selected` 不新造控件语义：用 `accessibilityDescription` 说明「已选中」，且整卡仍只占一个焦点位 |
| 禁业务耦合 | 内容槽只收 UI；不得内置封面/封面比例/行数截断策略；不得内置点击跳转 |

### 4.3 ListItem（列表行）

| 字段 | 值 |
|---|---|
| props | `title: string`（必填）；`subtitle?: string`；`leading?: ResourceStr`（图标）；`trailing: 'none' \| 'chevron' \| 'text' \| 'slot' = 'none'`；`trailingText?: string`；`selected: boolean = false`；`divider: boolean = true`。**不提供行高入参**（固定 `size.row.md`） |
| 事件 | `onClick?: () => void`；`onLongPress?: () => void` |
| 状态 | normal / pressed（整行状态层）/ disabled / selected |
| 尺寸档 | 行高 `size.row.md`(48)，两行文本时自动到 `size.row.md + space.lg`；左右内边距 `space.lg`；图标 `size.icon.md` |
| 可访问性 | 整行一个焦点；`accessibilityText` 拼接 title + subtitle（读屏不要读两遍）；trailing 为 'chevron' 时不朗读箭头 |
| 禁业务耦合 | **不画分隔线以外的东西**：分隔线由父 List 承载（既有契约已定，见 §7-⑤）；不得内置收藏/删除等业务动作；不得内置图片加载 |

### 4.4 Dialog（对话框）

| 字段 | 值 |
|---|---|
| props | **`controller`（必填）**：由 kit 提供的 `KitDialogController`（`open/close`）；**不提供 `show: boolean`**（受控布尔不可直译，既有契约已判，见 §7-③）；`title?: string`；`text?: string`；`body?`：`@Builder` 槽；`confirmText: string = '确定'`；`dismissText: string = '取消'`；`confirmEnabled: boolean = true`；`dismissible: boolean = true`（返回键/点遮罩） |
| 事件 | `onConfirm(): void`；`onDismiss(): void`；`onCancel(): void`（点遮罩单独上报，便于区分「取消」与「关闭」） |
| 状态 | normal / pressed（按钮内）/ disabled（`confirmEnabled=false`）/ loading（确认键可置 loading，防重复提交） |
| 尺寸档 | 宽度取屏宽 - `space.2xl`×2，最大 512vp；内边距 `space.xl`；圆角 `shape.lg`；遮罩 `scrim` |
| 可访问性 | 打开时焦点进入弹窗、关闭后焦点回到触发元素；标题为 `accessibilityText` 根；返回键等价 `dismissible`；`dismissible=false` 时不得靠手势关闭 |
| 禁业务耦合 | 不得内置「确认后调接口/写库」；文案全部由调用方传；不得内置颜色/主题选择器业务 |

### 4.5 BottomSheet（半模态）

| 字段 | 值 |
|---|---|
| props | **`controller`（必填）**：`KitSheetController`；**`detent: 'medium' \| 'large' = 'medium'`（只两档）**；`title?: string`；`startAction?: ResourceStr`；`endAction?: ResourceStr`；`gesturesEnabled: boolean = true`；`content`：`@Builder` 槽（必填） |
| 事件 | `onOpen(): void`；`onClose(): void`；`onDetentChange(d: 'medium' \| 'large'): void`；`onAction(kind: 'start' \| 'end'): void` |
| 状态 | normal / pressed（头部动作）/ disabled（动作不渲染） / loading（头部动作可置 loading） |
| 尺寸档 | 高度只有 medium（约 50% 屏高）与 large（约 90%），**不承诺中间 detent**；圆角 `shape.xl`；顶部拖拽条 `space.xs` 高；内边距 `space.lg` |
| 可访问性 | 打开后焦点进面板；`gesturesEnabled=false` 时仍必须能通过返回键/关闭按钮退出（可达性兜底）；头部动作必须有 `accessibilityText` |
| 禁业务耦合 | 不承接跨弹层队列/仲裁、不做窗口级注册表（既有契约判定不可自动，见 §7-④）；不得内置媒体控制、歌词、画布 |

### 4.6 Tabs（页签容器）

| 字段 | 值 |
|---|---|
| props | **`tabs: Array<{ key: string; label: string }>`（必填）**；`index: number = 0`（受控）+ `onIndexChange` 回调；`scrollable: boolean = true`；`barMode: 'fixed' \| 'scrollable' = 'scrollable'`；`badge?: Record<string, number \| 'dot'>`（按 key） |
| 事件 | `onIndexChange(index: number): void` |
| 状态 | normal / pressed（页签按压）/ disabled（`tabs[i].disabled` 时该页签禁点）/ loading（页内容 loading 由内容槽自己负责，不在 Tabs 内） |
| 尺寸档 | 条高 `size.tab`(48)；页签字号 `type.label.lg`；横向内边距 `space.lg`；指示条 `shape.full` + `primary` |
| 可访问性 | 每个页签可聚焦、`accessibilityText` 含 label；选中用 `accessibilitySelected` 类语义（不得只靠颜色）；Badge 数字并入页签朗读 |
| 禁业务耦合 | 页签数据必须由调用方给（不写死数组）；不得内置「按业务缓加载」策略；不得在 Tabs 内做数据拉取 |

### 4.7 SearchBar（搜索栏）

| 字段 | 值 |
|---|---|
| props | `placeholder: string = ''`；`value: string = ''`；`showCancel: boolean = true`；`cancelText: string = '取消'`；`autoFocus: boolean = false`；`maxLines: 1`（固定） |
| 事件 | `onChange(value: string): void`；`onSubmit(value: string): void`；`onCancel(): void`；`onClear(): void` |
| 状态 | normal / focused（描边 `primary`，**用 outline 而不是新状态名**）/ disabled / loading（右侧可换转圈，用于远端联想） |
| 尺寸档 | 高 `size.control.lg`(48)；圆角 `shape.full`；内边距 `space.lg`；字号 `type.body.lg` |
| 可访问性 | `accessibilityText` = placeholder；输入框有 `accessibilityDescription` 说明可清空；取消按钮触控区 ≥48 |
| 禁业务耦合 | 不做防抖（防抖在调用方）、不做历史记录、不做高亮（高亮属页面逻辑）；不内置语音 |

### 4.8 EmptyState（空态）

| 字段 | 值 |
|---|---|
| props | `icon?: ResourceStr`；`title: string`（必填）；`description?: string`；`actionText?: string`（有则渲染按钮，无则整块不占位） |
| 事件 | `onAction(): void`（仅 `actionText` 非空时有效） |
| 状态 | normal / pressed（action 按钮）/ disabled（无 action 即无）/ loading（不适用，LOADING 用 4.9） |
| 尺寸档 | 图标 `size.icon.lg`(32)；标题 `type.title.md`；描述 `type.body.sm`；上下留白 `space.3xl`；宽度 `'100%'` |
| 可访问性 | 整块作为一个 `accessibilityGroup`，标题为朗读入口；无 action 时不产生可聚焦节点 |
| 禁业务耦合 | 不得内置「重试/刷新」网络语义（`onAction` 是通用回调）；不得按业务写死文案 |

### 4.9 Loading（加载指示）

| 字段 | 值 |
|---|---|
| props | `size: 'sm' \| 'md' \| 'lg' = 'md'`（16/24/32vp）；`text?: string`（有则下方带一行 `type.body.sm`）；`mode: 'inline' \| 'overlay' = 'inline'`；`overlay` 时带 `scrim` 且吞掉点击 |
| 事件 | 无（`mode='overlay'` 不派发下层点击，但不上报） |
| 状态 | normal / disabled（不适用）/ loading（即自身）；**不提供进度百分比**，进度用 Slider 或专用进度件 |
| 尺寸档 | sm 16 / md 24 / lg 32（`size.icon.*`）；颜色 `primary`；overlay 遮罩 `scrim` |
| 可访问性 | `accessibilityText` = text ?? 「加载中」；overlay 打开时焦点限制在遮罩内，关闭后归还 |
| 禁业务耦合 | 不内置超时/重试/取消逻辑；不感知请求 |

### 4.10 Toast（轻提示）

| 字段 | 值 |
|---|---|
| props | `controller`（必填）：`KitToastController.show(options)`，options = `{ text: string; duration?: 'short' \| 'long' = 'short'; actionText?: string }`；**组件本体是覆盖层宿主**，不持有业务消息 |
| 事件 | `onAction(): void`（仅 `actionText` 非空）；`onDismiss(): void` |
| 状态 | normal / pressed（action）/ disabled（无）/ loading（不适用） |
| 尺寸档 | 底边距 `space.xl`；左右 `space.lg`；圆角 `shape.sm`；底色 `inverseSurface`、文字 `onInverseSurface`；字号 `type.body.md`；进出 180ms |
| 可访问性 | 出现时以 `accessibilityText` 播报一次（不打断读屏焦点）；带 action 时可聚焦；`long` 时长建议 ≥4s 以便读屏 |
| 禁业务耦合 | 不做排队/去重策略（由 controller 决定，且本文件不定义策略）；不内置错误码文案映射 |

实现注记：系统级 `promptAction.showToast` 不可定制样式，故 kit Toast 为自绘覆盖层；宿主页只需挂一次（根节点级别），不要在每页各挂一份。

### 4.11 Badge（角标）

| 字段 | 值 |
|---|---|
| props | `count: number = 0`；`max: number = 99`（超出显示 `max+`）；`dot: boolean = false`；`tone: 'primary' \| 'tertiary' \| 'error' = 'primary'`；内容由尾随槽（被标记元素）注入 |
| 事件 | 无（角标本身不可点；需要可点时用 Button + Badge 组合） |
| 状态 | normal / pressed（不适用）/ disabled（跟随宿主禁用，不自造）/ loading（不适用） |
| 尺寸档 | dot 直径 `space.sm`(8)；数字态高 `size.icon.sm`(16)、内边距 `space.xs`、圆角 `shape.full`；字号 `type.label.sm` |
| 可访问性 | 数字并入宿主 `accessibilityText`（「未读 3 条」），不单独成焦点；dot 必须有语义文案 |
| 禁业务耦合 | 不内置「未读=消息」这类业务语义；`count` 只做展示，不做取数 |

### 4.12 Switch（开关）

| 字段 | 值 |
|---|---|
| props | **`checked: boolean`（必填，受控）**；`disabled: boolean = false`；`size: 'sm' \| 'md' = 'md'`；`label?: string`（仅用于读屏，不渲染） |
| 事件 | `onChange(checked: boolean): void`（**只上报意图，不自己改状态**：受控组件回写由调用方完成） |
| 状态 | normal / pressed（状态层）/ disabled / loading（切换中可置 loading 防抖，视觉上轨道内转圈） |
| 尺寸档 | md：轨道 `size.control.lg`×28；sm：36×20；滑块圆角 `shape.full`；选中色 `primary` |
| 可访问性 | 角色为可勾选控件（`accessibilityChecked` 类语义）；触控区 ≥48；`label` 作为朗读文案 |
| 禁业务耦合 | 不得内置持久化（写 preferences 是调用方的事）；不得在组件内做权限判断 |

### 4.13 Slider（滑块）

| 字段 | 值 |
|---|---|
| props | **`value: number`（必填）**；`min: number = 0`；`max: number = 100`；`step: number = 1`；`disabled: boolean = false`；`showValue: boolean = false`（右侧显示当前值，格式由 `formatValue` 决定） |
| 事件 | `onChange(value: number): void`（拖动中连续）；`onChangeEnd(value: number): void`（松手一次，**持久化只认这个**） |
| 状态 | normal / pressed（滑块放大 1.15，120ms）/ disabled / loading（不适用） |
| 尺寸档 | 轨道高 `space.xs`(4)，滑块直径 `size.icon.md`(24)（触控区外扩至 48）；轨道圆角 `shape.full`；已选色 `primary`、未选 `surfaceVariant` |
| 可访问性 | 支持读屏增减手势；`accessibilityText` 含当前值；触控区 ≥48（滑块视觉可小） |
| 禁业务耦合 | 不内置单位换算（百分比/时间由调用方用 `formatValue` 处理）；不做播放进度绑定 |

### 4.14 Segmented（分段控制）

| 字段 | 值 |
|---|---|
| props | **`items: Array<{ key: string; label: string }>`（必填）**；**`selectedKey: string`（必填，受控）**；`size: 'sm' \| 'md' = 'md'`；`disabled: boolean = false` |
| 事件 | `onSelect(key: string): void` |
| 状态 | normal / pressed / disabled / loading（整段置 loading 时禁用点击） |
| 尺寸档 | 高 sm 32 / md 40（`size.control.*`）；内边距 `space.sm`；选中块圆角 `shape.full`、底色 `primaryContainer` 或 `elev.2` |
| 可访问性 | 每段可聚焦，选中态用 `accessibilitySelected` 类语义；`disabled` 时不产生可聚焦节点 |
| 禁业务耦合 | `items` 由调用方给（不写死枚举语义）；不内置「切换即刷新数据」 |

### 4.15 TopBar（顶部栏）

| 字段 | 值 |
|---|---|
| props | **`title: string`（必填）**；`back: boolean = true`；`actions: Array<{ key: string; icon: ResourceStr; label: string }> = []`；`scrollElevation: boolean = true`（滚动后加 `elev.1` 与描边） |
| 事件 | `onBack(): void`；`onAction(key: string): void` |
| 状态 | normal / pressed（图标按压）/ disabled（`back=false` 时不渲染返回；`actions[i].disabled` 时禁点）/ loading（动作可置 loading） |
| 尺寸档 | 高 `size.bar`(56)；左右内边距 `space.lg`；标题 `type.title.lg`；图标 `size.icon.md`；图标触控区 ≥48 |
| 可访问性 | 标题为页面标题语义；每个图标 `accessibilityText` 取 label；返回键文案固定「返回」 |
| 禁业务耦合 | **必须是自定义 Row，不得改用 Navigation 的标题栏**（patterns 明确「不套 Navigation 顶栏」，见 §7-⑦）；不得内置搜索/菜单业务逻辑 |

> 组件数：**15**（Button / Card / ListItem / Dialog / BottomSheet / Tabs / SearchBar / EmptyState / Loading / Toast / Badge / Switch / Slider / Segmented / TopBar）。
---

## 5 动效规范

### 5.1 三档时长

| 档位 | token | 用途（穷举，不许新用途） |
|---|---|---|
| 微交互 | `motion.duration.micro` = 120ms | 按压状态层、图标变色、Switch 滑块位移、Slider 滑块放大 |
| 短过渡 | `motion.duration.short` = 180ms | Toast 进出、Badge 出现/消失、Segmented 选中块移动、Tabs 指示条 |
| 中过渡 | `motion.duration.medium` = 240ms | Dialog/BottomSheet 进出、Tab 页切换、列表项进入（仅首屏） |

### 5.2 唯一主曲线

`motion.curve.standard = cubic-bezier(0.2, 0, 0, 1)`（M3 standard easing，见 <https://m3.material.io/styles/motion/easing-and-duration/tokens-specs>）。所有动效默认用它，**不设第二曲线**；弹性/回弹曲线需先加 token 并改本节（单独立项）。

动效属性只允许：`opacity`、`translate`、`scale`、`background`/`borderColor` 颜色值。禁止对 `width/height/margin` 做动画（会触发重排，长列表掉帧）。

### 5.3 系统「减少动效」降级

单一入口：`motionPolicy()`（一个只读适配层），返回 `{ reduce: boolean }`。**组件不得各自读系统设置**，只读 policy。

| 场景 | 正常 | 减少动效（`reduce = true`） |
|---|---|---|
| 状态层/颜色变化 | 120ms 交叉淡入 | 0ms 直接切换（无过渡） |
| Dialog / BottomSheet 进出 | 240ms 位移+淡入 | 0ms 直接显隐（不做位移，不淡入） |
| Toast 进出 | 180ms 淡入淡出 | 0ms 直接显隐；停留时长不缩短 |
| Tabs / Segmented 选中块移动 | 180ms 位移 | 0ms 跳到位 |
| 列表进入/滚动相关动效 | 按各组件定义 | 全部取消（不降级成更慢的动画） |
| 进度/加载转圈 | 持续旋转 | **不取消**（这是状态指示，不是装饰；若系统另有「禁用动画」语义，按 TBD-1 实测结果处理） |

规则：`reduce=true` 时**时长一律取 0，曲线保留 token 不变**（便于快照比对与将来恢复）；不得实现成「把 240 改成 100」这类折中。

未核验（TBD-1）：「减少动效」在 HarmonyOS 上的读取 API 尚未实测。候选方向：`@ohos.accessibility` 的能力查询、系统无障碍设置项、或配置项透传；在确认前实现必须只依赖 `motionPolicy()` 适配层，**适配层内部如何取值为实现阶段的核验任务**，本文件不指定 API，也不许在组件里直接调系统接口。

---

## 6 与既有资产的关系（复用，不重写）

### 6.1 三份既有契约的引用方式

| 既有文件 | 本文怎么用 | 不做什么 |
|---|---|---|
| `rules/ui-component-contracts.md` | 组件级重写仍按它的**八字段骨架**逐行填；本文 §4 提供「ArkUI 目标组件」这一格的目标形态（如 `kit/Button`） | 不替代、不改写它的字段顺序与验收点规则；不复制它的 Top50 表 |
| `rules/ui-arkui-patterns.md` | 页面级仍按 9 模式选骨架；本文 §6.2 只声明「哪个模式由哪些 kit 组件承载」 | 不复制骨架代码、不改它的页数/覆盖率数字、不新造第 10 个模式 |
| `rules/ui-props-mapping.md` | 属性级改写仍只查它的 `compose → arkui` 列；本文 token 的单位规则与它一致（`dp→vp`、`sp→fp`） | 不在本文重抄属性表；不发明新的 ArkUI 属性名 |

### 6.2 9 个实测模式 → kit 组件承载

模式编号、页数与「是否可生成」沿用 `rules/ui-arkui-patterns.md` §模式总览（[ui-arkui-patterns.md:22-34](../../../rules/ui-arkui-patterns.md)），此处只补承载关系。

| # | 模式 | 页数 | kit 承接组件 | 槽位接入点 | 明确不承接 |
|---|---|---|---|---|---|
| 1 | 页面壳 / 路由委托 | 82 | Loading（首帧）、Toast（宿主挂一次） | 壳层无 UI 结构槽；Loading 作为唯一首帧占位 | 不承接顶栏（壳层不许持有）、不承接内容组件 |
| 2 | 列表浏览页 | 39 | TopBar、ListItem、Card、EmptyState、Loading、Badge | 顶栏槽 ← TopBar；行槽 ← ListItem / Card；空态槽 ← EmptyState；首帧 ← Loading；未读数 ← Badge | 分页协议、滚动位置恢复、行内业务排版（61% 自定义行） |
| 3 | 设置项列表页 | 27 | ListItem、Switch、Slider、Segmented、SearchBar、Badge | 行槽 ← ListItem（开关行 = ListItem + Switch，滑块行 = ListItem + Slider，分段行 = ListItem + Segmented）；搜索槽 ← SearchBar | 设置值持久化、搜索过滤、分组吸顶 |
| 4 | Tab 分页容器 | 21 | Tabs（+ 每页复用模式 2 的组合） | 页签数据 ← Tabs.tabs；页内容槽 ← 模式 2 实例 | 页签与列表滚动联动、切页动画之外的跨页滚动位置共享 |
| 5 | 弹层宿主页 | 20 | Dialog、BottomSheet、Button、ListItem | 弹窗槽 ← Dialog；半模态槽 ← BottomSheet；按钮行 ← Button + ListItem（选项行） | 多 detent 档位、玻璃背板、弹层间互斥与队列仲裁 |
| 6 | 详情滚动页 | 10 | TopBar、Card、Button、Badge | 顶栏槽 ← TopBar；卡片堆叠 ← Card；底部操作区 ← Button；状态角标 ← Badge | 富文本正文排版、封面比例策略 |
| 7 | 搜索页 | 9 | SearchBar、ListItem、EmptyState | 搜索框槽 ← SearchBar；结果行槽 ← ListItem；空态槽 ← EmptyState | 关键词高亮（Text+Span 页面逻辑）、搜索历史、语音 |
| 8 | 自绘 / 阅读画布（不生成） | 9 | TopBar（可选返回）、Loading、EmptyState | 只有外壳可用 kit；正文槽不设模板 | 画布正文渲染、翻页动画、双指缩放、书签定位 |
| 9 | 播放器页（不生成） | 5 | TopBar、Slider（进度）、Button（控制）、BottomSheet（队列） | 控制条 ← Button 组 + Slider；播放队列 ← BottomSheet；顶栏 ← TopBar | 解码/播放控制、歌词时间轴与同步、封面 morph 动画、后台播放 |

合计覆盖：9 个模式全部有承载关系；其中 7 个机械模板（模式 1-7）由 kit 组件 + 页面骨架组成，2 个专用模式（8、9）只承接外壳，**正文/媒体栈不在 kit 范围内**。

### 6.3 落地顺序（与既有顺序声明不冲突）

`rules/ui-arkui-patterns.md` §顺序声明要求「先组件、后模板」（[ui-arkui-patterns.md:393-398](../../../rules/ui-arkui-patterns.md)）。kit 在这条顺序前面再加两道，方向一致：

1. **tokens**（§2）→ 2. **theme**（§3）→ 3. **基础组件**（§4 的 15 个）→ 4. **Top50 业务组件**（按 `ui-component-contracts.md` 用 kit 基础件拼）→ 5. **页面模板**（9 模式）→ 6. **逻辑行人工补**。

硬约束：**kit 的 15 个基础件 ≠ Top50 全量**。`TextCard` / `NormalCard` / `GlassCard` / `SelectionItemCard` 等 Top50 业务件必须「用 kit 的 Card 基座 + 槽派生」，不允许另写一套卡片；同理 `MediumTonalButton` 系列必须派生自 `Button` 的 variant/size，而不是新组件。

---

## 7 与既有契约的冲突与裁决

冲突一律以既有契约为准；下表每条都写明依据行号与本文的收敛方式。

| # | 冲突 / 边界 | 既有契约（依据） | 本文裁决 |
|---|---|---|---|
| ① | 命名层：既有用 Compose 侧名（`AppAlertDialog`、`AppModalBottomSheet`、`ClickableSettingItem`），本文用 ArkUI 目标侧名（`Dialog`、`BottomSheet`、`ListItem`） | [ui-component-contracts.md:48-80](../../../rules/ui-component-contracts.md) | 两套名各归其层：Compose 名只出现在组件重写契约，kit 名只出现在目标侧代码与本文；映射由 `ui-component-contracts.md` §4 的 Top50 清单逐条登记，**不新建第三套命名** |
| ② | 骨架字段数：契约规定八字段「顺序固定，不得增删」 | [ui-component-contracts.md:29-33](../../../rules/ui-component-contracts.md) | 本文的六段（props/事件/状态/尺寸/可访问性/禁业务耦合）是**库设计规格**，不替代组件契约；单组件重写仍填八字段，其中「ArkUI 目标组件」格写 `kit/<Name>` |
| ③ | Dialog 可见性：契约判定「布尔 show 不能直译，需 `dialogController.open()/close()`」，且 `show=false` 时完全不创建节点 | [ui-component-contracts.md:57-58](../../../rules/ui-component-contracts.md) | 照办：本文 `Dialog` 只给 `controller`，**不提供 `show: boolean`**；需要受控写法的调用方在宿主侧适配，kit 内不做双向布尔 |
| ④ | BottomSheet 能力：契约判定只有两档高度可近似，detent 曲线/玻璃背板/跨弹层 registry 不可自动 | [ui-component-contracts.md:66-69](../../../rules/ui-component-contracts.md) | 照办：本文只承诺 `medium/large` 两档、不承诺像素与曲线、不承接跨弹层队列与窗口级注册表（写入 §4.5 禁业务耦合列） |
| ⑤ | 分割线归属：契约判定「上一项画线」是父容器职责，`List` 层统一处理 | [ui-component-contracts.md:75-80](../../../rules/ui-component-contracts.md) | 照办：本文 `ListItem` 的 `divider` 只提供「是否留出分隔位置」的语义，实际线由父 List 以 `size.stroke` 画；kit 不提供 `SplicedColumnDivider` |
| ⑥ | 字面量 vs patterns 的必填样式：patterns 的「必填样式」列用 `padding(16.dp)`、`height(48.dp)`、`fontSize = 14.sp` 等 Compose 侧字面量 | [ui-arkui-patterns.md:48](../../../rules/ui-arkui-patterns.md)、[:87](../../../rules/ui-arkui-patterns.md)、[:145](../../../rules/ui-arkui-patterns.md)、[:330](../../../rules/ui-arkui-patterns.md) | 不冲突但要有承接：这些数字是 Compose 侧取值，kit 侧 token 刻意覆盖同一组值（8/12/16/48 → `space.sm`/`space.md`/`space.lg`/`size.row.md`；14/16sp → `type.label.lg`/`type.body.lg`），**不改 patterns 的数字，也不在 kit 里写字面量**（H1） |
| ⑦ | 顶栏形态：patterns 判定「不套 Navigation 顶栏」，壳层不持有 UI 结构 | [ui-arkui-patterns.md:26](../../../rules/ui-arkui-patterns.md)、[:43](../../../rules/ui-arkui-patterns.md) | 照办：本文 `TopBar` 明确为自定义 Row 组件，禁止改用 Navigation 标题栏（写入 §4.15 禁业务耦合列） |
| ⑧ | 属性级：`arkui` 列只写纯符号、单位 `dp→vp`/`sp→fp`、禁中文 | [ui-props-mapping.md:6](../../../rules/ui-props-mapping.md)、[:17](../../../rules/ui-props-mapping.md) | 照办：token 名与资源键只用符号；字号只走 fp（§2.4）；本文不重抄任何属性名，属性改写一律回查该表 |

结论：**没有需要推翻既有契约的冲突**；冲突集中在「命名层」与「字段数」两点，已按上表分层收敛。若后续发现必须改既有契约，先改契约并留痕，再改本文。
---

## 8 验收

> 本节定义的是**目标验收**：`templates/arkui-kit/` 尚未落地，条目现在不可执行；落到仓库时按本文建 gallery 页与检查脚本，逐条转成可跑用例。**现状**：仓库里只有 `rules/ui-component-contracts.md`（Compose→ArkUI 组件契约）与 `rules/ui-arkui-patterns.md`（9 模式页面模板），kit 一行代码都没有——不要以为这些检查已经在跑。

### 8.1 视觉快照点

快照由 `apk2hap ui-check --snapshots <dir>` 产出（默认 `out/ui-check/<bundle>`）；`--snapshots` **只写不做基线比对**，所以「快照点」= 一组命名固定的必拍画面，比对靠人工或后续工具（TBD-3）。

命名：`<route>/<component>-<variant|size>-<state>-<theme>.png`，由 gallery 的 route 划分目录，文件名里的四段必须齐。

最小必拍集（每组件每主题都拍；全量 = 变体 × 状态全交叉，暂不作为门槛）：

| 组件 | 变体/尺寸取样 | 状态取样 | 张数（×2 主题） |
|---|---|---|---|
| Button | filled-lg / tonal-md / outlined-md / text-sm | normal、disabled、loading | 4 × 3 = 12 |
| Card | elevation 0 / 1 / 3 | normal、selected | 3 × 2 = 6 |
| ListItem | 单行 / 双行 / 带 trailing | normal、selected、disabled | 3 × 3 = 9 |
| Dialog | 无 body / 有 body | normal、confirmEnabled=false | 2 × 2 = 4 |
| BottomSheet | medium / large | normal | 2 |
| Tabs | 3 页签 / 可滚动 8 页签 | normal、含 Badge | 2 × 2 = 4 |
| SearchBar | 空值 / 有值+取消 | normal、focused | 2 × 2 = 4 |
| EmptyState | 仅标题 / 标题+描述+action | normal | 2 |
| Loading | inline-md / overlay-lg | loading | 2 |
| Toast | 纯文本 / 带 action | normal | 2 |
| Badge | dot / count / 上限 99+ | normal | 3 |
| Switch | md / sm | on、off、disabled | 2 × 3 = 6 |
| Slider | 带 showValue / 不带 | normal、disabled | 2 × 2 = 4 |
| Segmented | 2 段 / 4 段 | normal、selected、disabled | 2 × 3 = 6 |
| TopBar | 带返回+2 动作 / 仅标题 | normal、滚动后 elevation | 2 × 2 = 4 |

判据（每张）：① 两种主题都拍；② 组件边界在快照里的位置与 gallery 固定布局一致（同 route 同坐标，便于肉眼 diff）；③ 大字模式下（系统字体 200%）至少重新拍一次 Button / ListItem / TopBar 三张，确认不截断。

### 8.2 可达性用例（ui-check 能定位并点达）

**硬事实（决定验收怎么写）**：`ui-check` 的 `enter` 只支持 `{"type":"start"}` 与 `{"type":"tap","x":<number>,"y":<number>}`，**没有按 id/文本定位的点击**（[src/device/ui-check.ts:1006-1022](../../../src/device/ui-check.ts)）。因此「能定位并点达」只能这样实现：

1. 建一个 **gallery 页**（route 名 `kit-gallery`），每个组件放在**固定坐标的格子**里；坐标来源是同一台设备的 `hdc dump` 输出（`bounds` 字段），不是手算。
2. 每个组件一条 route，`enter` 用上一步校准出的 `tap` 坐标；`expectKey` 指向 expect.json 里该组件的一组阈值。
3. 判定靠 expect.json 的字段：`minNodes`、`minTextNodes`、`litPct`、`mustContainTypes`、`forbidLog`，以及动作前后 dump 的归一化 diff（字段含 `type/bounds/text/originalText/checked/selected/childCount`，[src/device/ui-check.ts:544](../../../src/device/ui-check.ts)）——**开关/分段/页签的选中变化用 `checked`/`selected` 落到 diff 里**，不要只截图看看。

示例（坐标是占位值，落地时用 dump 校准后替换）：

```json
[
  { "route": "kit-gallery", "enter": null, "expectKey": "gallery-first-screen" },
  { "route": "kit-gallery/switch", "enter": { "type": "tap", "x": 540, "y": 812 }, "expectKey": "switch-toggle" },
  { "route": "kit-gallery/button", "enter": { "type": "tap", "x": 360, "y": 420 }, "expectKey": "button-open-dialog" }
]
```

```json
{
  "gallery-first-screen": { "minNodes": 40, "minTextNodes": 15, "litPct": 0.98, "mustContainTypes": ["Text"], "forbidLog": [] },
  "switch-toggle": { "minNodes": 40, "minTextNodes": 15, "litPct": 0.98, "mustContainTypes": ["Toggle"], "forbidLog": [] },
  "button-open-dialog": { "minNodes": 40, "minTextNodes": 18, "litPct": 0.98, "mustContainTypes": ["Dialog"], "forbidLog": [] }
}
```

坐标纪律（必须写进 gallery 的 README，否则用例不可复现）：

- `tap` 是**设备像素**，与实例分辨率、系统字体缩放、显示大小绑定；换设备/改缩放后**全部坐标重算**，不许沿用。
- 校准流程三步：`hdc shell uitest dumpLayout`（或 `ui-check` 的首屏 dump）取组件 `bounds` → 取中心点 → 写回 routes.json；坐标与 `expectKey` 一起接受 review。
- `mustContainTypes` 里的类型名（如 `Toggle`、`Dialog`、`Slider`）取 dump 输出里的实际组件类型，**以首次实测为准，不许按经验猜写**；`ui-check` 的默认值只有 `["Text"]`，猜错会直接判 FAIL。
- 每个组件至少一条「点得动且状态变了」的用例（Button 点击开 Dialog、Switch 切换、Segmented 换段、Tabs 切页、SearchBar 输入后 onClear），以及一条「disabled 点不动」的用例（diff 必须为空）。

每个组件的可达性必备项（六项，逐条打勾）：

1. 触控区 ≥ `size.touch.min`（48vp），dump 里 `bounds` 高度/宽度都成立；
2. 图标/纯图标元素有 `accessibilityText`，dump 里能看到对应文本；
3. 可交互元素在 dump 里可聚焦（不是被父 `accessibilityGroup` 吞掉且自身无文案）；
4. 文案不截断（大字模式 200% 下 `originalText` 完整）；
5. 选中/勾选语义落到 `checked`/`selected`（不是只改颜色）；
6. disabled 时点击不产生 diff（真禁用，而不是「看着灰但仍然响应」）。

### 8.3 「token 里不许出现字面量」静态检查

检查对象：`templates/arkui-kit/components/**/*.ets`、`templates/arkui-kit/patterns/**/*.ets`。
白名单（唯一允许字面量的地方）：`tokens/**`、`theme/**`、`resources/**`。

| 规则 | 正则（命中即违规） | 说明 |
|---|---|---|
| K1 颜色 | `#[0-9a-fA-F]{3,8}\b`、`0x[0-9a-fA-F]{6,8}\b`、`Color\.[A-Z][A-Za-z]+` | 只许 `$r('app.color.kit_…')`；`Color.Transparent` 也不许（改用 `kit.color.surface` 加透明度 token） |
| K2 尺寸/字号 | `(?<![A-Za-z0-9_$])(width|height|size|padding|margin|space|fontSize|fontWeight|borderRadius|gap)\s*[(:]\s*-?\d+(\.\d+)?` | 只许 token 或档位；`width('100%')` 走白名单 |
| K3 动效 | `cubic-bezier\(`、`\d+\s*ms\b`、`duration\s*[(:]\s*\d+` | 只许 `motion.duration.*` 与 `motion.curve.standard` |
| K4 透明度 | `opacity\s*[(:]\s*0?\.\d+` | 只许 `state.*` token |
| K5 业务词 | 组件目录内的中文业务词（书、章节、收藏、播放、书架、目录、阅读、下载、缓存） | 词表维护在 `templates/arkui-kit/forbid-words.txt`，命中需在注释里写明「这是示例文案」才放行 |

白名单字面量（K1-K4 都不判）：`0`、`1`、`-1`、`'100%'`、`100%`；整行含 `$r(` 的行不判 K3（token 值由资源系统给）。

判据与退出码：命中 0 处 → `exit 0`；命中 ≥1 → `exit 1`，逐条输出 `file:line:rule:命中片段`；缺目录/参数错 → `exit 2`。建议落点为 `scripts/check-kit-tokens.mjs`，并配 `tests/check-kit-tokens.test.ts` 的正例/反例夹具（反例必须能红，否则是空转）。

已知盲区（必须写进脚本注释）：`lint-arkts` 只检查**编译图内**的 `.ets`，孤儿文件是覆盖盲区（issue #16），所以这条规则**不能挂到 lint-arkts 上等它兜**，必须自己做目录级扫描。

### 8.4 组件完成定义（DoD）

1. 契约逐字段对齐本文 §4 对应小节（props 名、默认值、事件名、状态集合、尺寸档、可访问性、禁业务耦合七项都有落地）；
2. H1-H4 四条硬规则全过，§8.3 检查 `exit 0`；
3. gallery 里两套主题 + 必拍快照齐（§8.1）；
4. ui-check 的「点得动 / disabled 点不动」两组用例 `exit 0`（§8.2）；
5. 大字模式（200%）下 Button / ListItem / TopBar 不截断；
6. 在 `ui-component-contracts.md` 的 Top50 清单里，凡由该组件承载的条目，「ArkUI 目标组件」格已回填 `kit/<Name>`。

---

## 9 未决、未核验与风险

| 编号 | 事项 | 现状 | 处置 |
|---|---|---|---|
| D-20261203-01 | 是否确认 Material 3 为第一套风格 | **未答复** | 本文只用 M3 作默认 token 值，组件契约不含 M3 专有分支；换风格只换 token 表 + theme 映射（§3） |
| TBD-1 | 系统「减少动效」开关的读取 API | 未实测 | 只经 `motionPolicy()` 适配层；适配层内部取值是实现阶段核验任务，不许在组件里直连系统接口 |
| TBD-2 | theme provider 的具体 API（`WithTheme` / `AppStorage` / `ColorMode`） | 未实测 | 落地前做「两主题切换」最小页验证，成功后才写进实现；本文不指定 |
| TBD-3 | 视觉基线 diff | `ui-check` 只写快照不做基线比对 | 先人工比对；要自动化需另做基线比对工具，不在本文件承诺 |
| TBD-4 | gallery 坐标与设备绑定 | `enter.tap` 用设备像素 | 换设备/换缩放必须重算坐标（§8.2 坐标纪律）；坐标与 expectKey 一起 review |
| TBD-5 | `templates/arkui-kit/` 尚未落地 | 目录、脚本、gallery 都不存在 | 本文 §1 的路径是**建议布局**；落地时先建 tokens+theme+Button 一个纵切，再按 §6.3 顺序铺开 |
| TBD-6 | 组件与 Top50 的对齐关系 | 本文 15 个基础件 ≠ Top50 全量 | 每落一个 Top50 组件就在 `ui-component-contracts.md` 的「ArkUI 目标组件」格回填 `kit/<Name>`，形成单向映射 |

风险提示：本文件的多处验收（§8）目前**没有被测物**——它们是落地时的门槛，不是已通过的证据。任何引用本文的交付说明都必须写明「kit 未落地，验收条目为设计目标」。

---

## 10 依据

| 依据 | 位置 / 来源 |
|---|---|
| 组件级八字段骨架、AlertDialog/BottomSheet/SettingItem 判定 | `rules/ui-component-contracts.md`：[16-33](../../../rules/ui-component-contracts.md)、[52-58](../../../rules/ui-component-contracts.md)、[63-69](../../../rules/ui-component-contracts.md)、[74-80](../../../rules/ui-component-contracts.md) |
| 9 个页面模式、页数、顺序声明、必填样式 | `rules/ui-arkui-patterns.md`：[22-34](../../../rules/ui-arkui-patterns.md)、[393-398](../../../rules/ui-arkui-patterns.md)、[48](../../../rules/ui-arkui-patterns.md)、[87](../../../rules/ui-arkui-patterns.md)、[145](../../../rules/ui-arkui-patterns.md)、[330](../../../rules/ui-arkui-patterns.md) |
| 属性级口径（六族、纯符号、`dp→vp`/`sp→fp`） | `rules/ui-props-mapping.md`：[5-20](../../../rules/ui-props-mapping.md) |
| `ui-check` 的 enter 只支持 start/tap | `src/device/ui-check.ts`：[1006-1022](../../../src/device/ui-check.ts) |
| `ui-check` 的 expect 字段与默认值 | `src/device/ui-check.ts`：[237-246](../../../src/device/ui-check.ts)、[47-49](../../../src/device/ui-check.ts)、[982-988](../../../src/device/ui-check.ts) |
| `ui-check` 动作 diff 的归一化字段 | `src/device/ui-check.ts`：[515-544](../../../src/device/ui-check.ts) |
| M3 颜色角色（角色名，不取色值） | <https://m3.material.io/styles/color/roles>（写本文时实测 HTTP 200） |
| M3 动效 token（standard easing `cubic-bezier(0.2, 0, 0, 1)`） | <https://m3.material.io/styles/motion/easing-and-duration/tokens-specs>（实测 HTTP 200） |

关于 M3 色值与 type scale：本文件的数值取自 M3 公开规范的 role/scale 结构；**具体色值不在本文件锁定**，由 §3 的 theme 映射在落地时生成并用对比度检查（§2.1）验一遍。



