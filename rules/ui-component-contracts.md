# Compose 组件重写契约（ui-component-contracts）

[文档索引](README.md)

> 对象：legado（GPL-3.0）Top 50 高复用 Compose 自研组件。本文件只描述「怎么重写成 ArkUI」，不含其实现代码。
> 关系：组件映射见 `rules/ui-mapping.json`（28 条 components + candidateTargets），属性映射见 `rules/ui-props-mapping.md`（133 条），本文件只引用不重抄。

## 1. 用法（agent 执行顺序）

1. 在 §4 的 Top 50 待填清单里按组件名查表；命中且已有 exemplar 的，直接对照 §3 的同名小节开工。
2. 命中但无 exemplar 的：复制 §2 的骨架表，八行逐行填；填不出来的一律写「未知（需读源码）」而不是猜。
3. 属性级改写一律查 `rules/ui-props-mapping.md` 的 compose 列，命中就照抄 arkui 列；未命中的记进「已知风险」，不要自行发明属性名。
4. 交付前逐条过「验收点」；勾不全的不许标 done，把未勾项写进「已知风险」。
5. 组件不在 Top 50 的：先用 `rules/ui-mapping.json` 的 components 判定目标组件与是否 unmappedKnown，再决定是否新开契约。

## 2. 骨架（所有 Top 50 组件通用，八字段固定）

| 字段 | 值 |
| --- | --- |
| 引用次数 / 函数体行数 / 所在文件 | 引用次数 + bodyLines + 源码相对路径与行号 |
| 输入 props（名称 + 类型 + 是否必填） | 逐项写「名称: 类型 = 默认值（必填/可选）」 |
| 状态来源（remember / state 提升 / 外部传入） | 写清 remember 了什么、哪些由调用方传入、哪些来自主题或 CompositionLocal |
| 交互（点击/长按/滚动/手势） | 列全回调与手势，含「无」也要写无 |
| ArkUI 目标组件 | 单个组件名或组合式；与 ui-mapping.json 一致时标出处 |
| 属性映射引用（ui-props-mapping 的 compose 列条目） | 列 compose 列原文，不复制 arkui 值 |
| 验收点（可逐条打勾） | 编号列表，每条都是可观测现象，不写「效果一致」这种空话 |
| 已知风险 / 不可自动部分 | 无等价 API、需资源化、语义漂移、需要人工决策的点 |

填写规则：
- 八字段顺序固定，不得增删；没有内容写「无」或「未知（需读源码）」。
- 「ArkUI 目标组件」只写组件名（可加组合），不写业务逻辑。
- 「属性映射引用」只写 compose 列条目原文，避免与 ui-props-mapping.md 产生第二份事实。
- 验收点至少 2 条；每条对应一个可编译后可观察的结果。

## 3. Exemplar（4 个，签名均按源码核对）

### AppText（纯文本样式，难度低）
| 字段 | 值 |
| --- | --- |
| 引用次数 / 函数体行数 / 所在文件 | 728 次 / 100 行 / ui/widget/components/text/AppText.kt:22（String 重载）与 :72（AnnotatedString 重载） |
| 输入 props（名称 + 类型 + 是否必填） | text: String（必填）；modifier: Modifier = Modifier（可选）；color: Color = Unspecified；fontSize: TextUnit = Unspecified；fontStyle: FontStyle? = null；fontWeight: FontWeight? = null；fontFamily: FontFamily? = null；letterSpacing: TextUnit = Unspecified；textDecoration: TextDecoration? = null；textAlign: TextAlign? = null；lineHeight: TextUnit = Unspecified；overflow: TextOverflow = Clip；softWrap: Boolean = true；maxLines: Int = Int.MAX_VALUE；minLines: Int = 1；onTextLayout: ((TextLayoutResult) -> Unit)? = null；style: TextStyle? = null |
| 状态来源（remember / state 提升 / 外部传入） | 无 remember，全部 state 提升由调用方传参；默认值来自 LegadoTheme.typography.bodyMedium 与 colorScheme.onSurface（主题 token）；color 缺省走 color → style.color → onSurface 三级回落 |
| 交互（点击/长按/滚动/手势） | 无点击与手势；只有 onTextLayout 测量回调（ArkUI 无等价回调） |
| ArkUI 目标组件 | Text（与 rules/ui-mapping.json components.AppText = Text 一致） |
| 属性映射引用（ui-props-mapping 的 compose 列条目） | Text("Hello")；maxLines = 1；overflow = TextOverflow.Clip；softWrap = false；textAlign = TextAlign.Center；lineHeight = 20.sp；letterSpacing = 0.5.sp；textDecoration = TextDecoration.Underline；fontSize = 14.sp；fontWeight = FontWeight.Bold；fontStyle = FontStyle.Italic；fontFamily = FontFamily.SansSerif |
| 验收点（可逐条打勾） | 1. 14/16/24 sp 三档字号渲染与 fp 等值；2. maxLines+overflow 截断形态与 Android 一致；3. color 缺省时回落 onSurface 主题色且主题切换跟随；4. softWrap=false 时长文本单行省略；5. textAlign 三态（Start/Center/End）对齐正确 |
| 已知风险 / 不可自动部分 | AnnotatedString 富文本（Span 样式）无等价物，需 StyledString 重写；onTextLayout 回调不可替代；minLines 在 ArkUI 无属性对应；主题 token 必须先资源化（$r）再引用，禁止硬编码色值 |
### AppAlertDialog（弹窗，难度中）
| 字段 | 值 |
| --- | --- |
| 引用次数 / 函数体行数 / 所在文件 | 170 次 / 206 行 / ui/widget/components/alert/AppAlertDialog.kt:40 |
| 输入 props（名称 + 类型 + 是否必填） | modifier: Modifier = Modifier；show: Boolean（必填）；onDismissRequest: () -> Unit（必填）；title: String? = null；text: String? = null；content: (@Composable () -> Unit)? = null；confirmText: String = "确定"；onConfirm: (() -> Unit)? = null；confirmEnabled: Boolean = true；dismissText: String = "取消"；onDismiss: (() -> Unit)? = null |
| 状态来源（remember / state 提升 / 外部传入） | show 完全由调用方控制（受控弹窗），组件内不持有可见性状态；内部按 composeEngine 三分支（Miuix WindowDialog / Mochi overlay / Material 弹窗）选择渲染路径，属主题运行时配置而非局部状态 |
| 交互（点击/长按/滚动/手势） | 确认与取消按钮点击；点遮罩与返回键都触发 onDismissRequest；confirmEnabled=false 时确认键禁用；content 区可滚动 |
| ArkUI 目标组件 | AlertDialog（全局弹窗 API，一次性文案场景）；带自定义 content 时必须改 CustomDialogController + @Builder（rules/ui-mapping.json candidateTargets 已登记 AlertDialog） |
| 属性映射引用（ui-props-mapping 的 compose 列条目） | padding(16.dp)；Arrangement.spacedBy(12.dp)；weight(1f)；fontSize = 16.sp；background(Color.White)；border(1.dp, Color.Gray)；enabled = false；clickable(enabled = false) |
| 验收点（可逐条打勾） | 1. show=false 时完全不创建节点；2. title/text/content 三选一渲染且不重复；3. onConfirm 与 onDismiss 为 null 时对应按钮不渲染；4. confirmEnabled=false 时确认按钮不可点且置灰；5. 返回键与点遮罩都走 onDismissRequest |
| 已知风险 / 不可自动部分 | 布尔 show 不能直译为属性，需改成 dialogController.open()/close() 命令式调用；三套引擎分支在 ArkUI 只保留一套，另两套删除；Mochi 玻璃背板需 backgroundBlurStyle 近似且不保证像素一致 |
### AppModalBottomSheet（半模态，难度高）
| 字段 | 值 |
| --- | --- |
| 引用次数 / 函数体行数 / 所在文件 | 131 次 / 332 行 / ui/widget/components/modalBottomSheet/AppModalBottomSheet.kt:92（注意：analysis.json 把该函数记在 ui/main/home/HomeScreen.kt，那边是同名本地包装，签名以此处为准） |
| 输入 props（名称 + 类型 + 是否必填） | show: Boolean（必填）；onDismissRequest: () -> Unit（必填）；modifier: Modifier = Modifier；title: String? = null；startAction: (@Composable () -> Unit)? = null；endAction: (@Composable () -> Unit)? = null；animateContentSize: Boolean = true；contentWindowInsets: @Composable () -> WindowInsets = { BottomSheetDefaults.modalWindowInsets }；contentPaddingEnabled: Boolean = true；sheetGesturesEnabled: Boolean = true；mochiLayout: MochiSheetLayout = HalfScreen；content: @Composable ColumnScope.() -> Unit（必填尾随 lambda） |
| 状态来源（remember / state 提升 / 外部传入） | show 由调用方传入；内部 rememberMochiSheetState 持有 detent 状态，并用 LaunchedEffect(show) 驱动 show()/hide()；LocalMochiBackdrop 经 CompositionLocal 下发给内容；Large detent 时 DisposableEffect 把 state 注册进 registry 做跨弹层协调 |
| 交互（点击/长按/滚动/手势） | 下滑关闭与 detent 拖拽（sheetGesturesEnabled 开关）；返回键经 local back dispatcher 关闭；IME padding 与 contentWindowInsets 联动；animateContentSize 控制内容高度动画 |
| ArkUI 目标组件 | Sheet（通过 .bindSheet(isShow, builder, options) 挂宿主），高度档用 detentHeight 两档近似；跨 Activity window 的 Compatibility 分支直接删除 |
| 属性映射引用（ui-props-mapping 的 compose 列条目） | padding({ left: 16, right: 16, top: 8, bottom: 8 })；Arrangement.spacedBy(8.dp)；weight(1f, fill = false)；height(48.dp)；background(Color.White)；border(2.dp, Color.Black, RoundedCornerShape(4.dp))；alpha(0.5f) |
| 验收点（可逐条打勾） | 1. show=true 弹出、下拉或返回键关闭并回调 onDismissRequest；2. title/startAction/endAction 头部三件套布局正确；3. sheetGesturesEnabled=false 时不可拖拽；4. 内容高度变化时面板跟随且不塌陷；5. 键盘弹起时内容不被 TabBar 遮挡 |
| 已知风险 / 不可自动部分 | 半模态只有两档高度可近似，Medium/Large 实际像素与 detent 曲线有偏差；玻璃背板与弹性动画不可自动；registry 跨弹层协调需重新设计（ArkUI 无窗口级 sheet 注册表）；show 布尔要改成 bindSheet 的绑定态并处理竞态 |
### ClickableSettingItem（可点击行，难度中低）
| 字段 | 值 |
| --- | --- |
| 引用次数 / 函数体行数 / 所在文件 | 124 次 / 42 行 / ui/widget/components/settingItem/ClickableSettingItem.kt:17 |
| 输入 props（名称 + 类型 + 是否必填） | title: String（必填）；modifier: Modifier = Modifier；description: String? = null；option: String? = null；imageVector: ImageVector? = null；onLongClick: (() -> Unit)? = null；trailingContent: (@Composable () -> Unit)? = null；onClick: () -> Unit（必填） |
| 状态来源（remember / state 提升 / 外部传入） | 无状态；渲染前无条件调用 SplicedColumnDivider()，分割线依赖父容器的「拼接列」约定，属隐式外部状态 |
| 交互（点击/长按/滚动/手势） | 整行 onClick（必填）；onLongClick 可空；尾随内容缺省渲染右箭头图标；点击反馈由底层组件提供涟漪 |
| ArkUI 目标组件 | Row 组合（Image + Column(Text, Text) + 尾随 Text/插槽），整行 onClick 加 gesture(LongPressGesture)；分割线上移到父 List 的 divider 统一处理（rules/ui-mapping.json 里 SettingItem 仍在 unmappedKnown，本契约可作为新增候选依据） |
| 属性映射引用（ui-props-mapping 的 compose 列条目） | padding(horizontal = 16.dp, vertical = 8.dp)；Arrangement.spacedBy(8.dp)；fillMaxWidth()；height(48.dp)；fontSize = 16.sp；fontWeight = FontWeight.Medium；background(Color.Transparent)；textAlign = TextAlign.Start |
| 验收点（可逐条打勾） | 1. description/option/imageVector 四种有无组合下布局不塌；2. 点击热区覆盖整行含图标与尾随区；3. onLongClick 为 null 时长按不拦截（不抢占 onClick）；4. 连续两项之间只有一条分割线；5. 自定义 trailingContent 不改变行高 |
| 已知风险 / 不可自动部分 | onLongClick 与 onClick 在 ArkUI 需 gesture 与 onClick 共存并调优先级，容易双击冲突；SplicedColumnDivider 的「上一项画线」约定在 ArkUI 属父容器职责，必须在 List 层重写；imageVector 需转 $r 资源，图标语义可能丢失 |
## 4. Top 50 待填清单（46 个，按引用次数降序；4 个 exemplar 已在上节）

| # | 组件 | 引用次数 | 函数体行数 | 所在文件（相对 app/src/main/java/io/legado/app/） | 已有 exemplar |
| --- | --- | --- | --- | --- | --- |
| 1 | RoundDropdownMenuItem | 346 | 163 | ui/widget/components/menuItem/RoundDropdownMenuItem.kt | 否 |
| 2 | SearchableSetting | 196 | 23 | feature/settings/search/SearchableSettingsList.kt | 否 |
| 3 | MediumTonalButton | 184 | 32 | ui/widget/components/button/series/MediumTonalButton.kt | 否 |
| 4 | AppTextField | 155 | 199 | ui/widget/components/AppTextField.kt | 否 |
| 5 | AppIcon | 155 | 44 | ui/widget/components/icon/AppIcon.kt | 否 |
| 6 | SwitchSettingItem | 120 | 46 | ui/widget/components/settingItem/SwitchSettingItem.kt | 否 |
| 7 | TinySwitchSettingItem | 113 | 31 | ui/widget/components/settingItem/TinySettingItems.kt | 否 |
| 8 | GlassCard | 93 | 31 | ui/widget/components/card/GlassCard.kt | 否 |
| 9 | RoundDropdownMenu | 86 | 71 | ui/widget/components/menuItem/RoundDropdownMenu.kt | 否 |
| 10 | NormalCard | 83 | 31 | ui/widget/components/card/GlassCard.kt | 否 |
| 11 | TopBarActionButton | 83 | 17 | ui/widget/components/topbar/TopBarButton.kt | 否 |
| 12 | SmallPlainButton | 74 | 33 | ui/widget/components/button/series/SmallPlainButton.kt | 否 |
| 13 | AppScaffold | 70 | 219 | ui/widget/components/AppScaffold.kt | 否 |
| 14 | TinyClickableSettingItem | 66 | 28 | ui/widget/components/settingItem/TinySettingItems.kt | 否 |
| 15 | defaultScrollBehavior | 63 | 15 | ui/widget/components/topbar/GlassMediumFlexibleTopAppBar.kt | 否 |
| 16 | TinySliderSettingItem | 61 | 87 | ui/widget/components/settingItem/TinySettingItems.kt | 否 |
| 17 | GlassMediumFlexibleTopAppBar | 60 | 149 | ui/widget/components/topbar/GlassMediumFlexibleTopAppBar.kt | 否 |
| 18 | AnimatedTextLine | 59 | 61 | ui/widget/components/text/AnimatedText.kt | 否 |
| 19 | SplicedColumnGroup | 57 | 127 | ui/widget/components/SplicedColumnGroup.kt | 否 |
| 20 | resolve | 55 | 14 | help/coil/MangaZoomableImageSource.kt | 否 |
| 21 | TextCard | 54 | 63 | ui/widget/components/card/TextCard.kt | 否 |
| 22 | adaptiveContentPadding | 54 | 42 | ui/theme/AdaptivePadding.kt | 否 |
| 23 | SmallTonalButton | 54 | 41 | ui/widget/components/button/series/SmallTonalButton.kt | 否 |
| 24 | TinyDropdownSettingItem | 49 | 82 | ui/widget/components/settingItem/TinySettingItems.kt | 否 |
| 25 | MenuItemIcon | 48 | 13 | ui/widget/components/menuItem/RoundDropdownMenuItem.kt | 否 |
| 26 | EmptyMessage | 46 | 89 | ui/widget/components/EmptyMessage.kt | 否 |
| 27 | CompactSwitchSettingItem | 46 | 55 | ui/widget/components/settingItem/CompactSettingItems.kt | 否 |
| 28 | SliderSettingItem | 40 | 223 | ui/widget/components/settingItem/SliderSettingItem.kt | 否 |
| 29 | DropdownListSettingItem | 40 | 100 | ui/widget/components/settingItem/ListSettingItem.kt | 否 |
| 30 | SectionTitle | 35 | 18 | ui/config/themeManage/EditThemeSheet.kt | 否 |
| 31 | SettingItem | 33 | 161 | ui/widget/components/settingItem/SettingItem.kt | 否 |
| 32 | AppCircularProgressIndicator | 33 | 29 | ui/widget/components/progressIndicator/AppCircularProgressIndicator.kt | 否 |
| 33 | CoilBookCover | 31 | 179 | ui/widget/components/image/cover/CoilBookCover.kt | 否 |
| 34 | CheckboxItem | 30 | 59 | ui/widget/components/checkBox/CheckboxItem.kt | 否 |
| 35 | AppFloatingActionButton | 29 | 76 | ui/widget/components/AppFloatingActionButton.kt | 否 |
| 36 | SelectionItemCard | 27 | 73 | ui/widget/components/card/SelectionItemCard.kt | 否 |
| 37 | adaptiveHorizontalPadding | 27 | 10 | ui/theme/AdaptivePadding.kt | 否 |
| 38 | OptionCard | 26 | 33 | ui/widget/components/modalBottomSheet/OptionSheet.kt | 否 |
| 39 | ColorPickerSheet | 24 | 113 | ui/widget/components/dialog/ColorPickerSheet.kt | 否 |
| 40 | MediumPlainButton | 24 | 32 | ui/widget/components/button/series/MediumPlainButton.kt | 否 |
| 41 | ConfirmDismissButtonsRow | 23 | 49 | ui/widget/components/button/ConfirmDismissButtonsRow.kt | 否 |
| 42 | CompactDropdownSettingItem | 22 | 78 | ui/widget/components/settingItem/CompactSettingItems.kt | 否 |
| 43 | FilePickerSheet | 22 | 57 | ui/widget/components/filePicker/FilePickerSheet.kt | 否 |
| 44 | Content | 21 | 675 | base/BaseComposeActivity.kt | 否 |
| 45 | SearchBar | 21 | 118 | ui/widget/components/SearchBar.kt | 否 |
| 46 | CompactSliderSettingItem | 20 | 110 | ui/widget/components/settingItem/CompactSettingItems.kt | 否 |

## 5. 来源与许可

输入为 legado 工程（GPL-3.0）的公开 Composable 名称、参数签名与调用统计（out/research/compose-rewrite/analysis.json），以及 out/real/legado-main 源码快照的只读核对；未复制其函数体代码或注释原文，本文件为自写技术描述。
legado 的 GPL-3.0 仅约束其代码分发，本契约不含其代码；若后续要移植其实现细节，需另按 GPL 兼容性评估，不能把函数体贴进本仓库。
