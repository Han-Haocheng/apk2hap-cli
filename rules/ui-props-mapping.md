# Compose → ArkUI 属性映射（ui-props-mapping）

[文档索引](README.md)

> 范围：只做 size / spacing / color / text / font / visibility 六族高频修饰符，不做布局约束、动画变换、滚动与输入法族。
> 口径：`compose` 列是 Compose 修饰符或组件参数；`arkui` 列只写纯符号，禁中文；`note` 列是唯一允许中文的说明列。
> 排产依据：`../docs/ui-headroom.md` §2.2 的 Modifier 实测频次（Modifier 前缀共用 4,746 次）。

- **schema**：`ui-props-mapping/1`。本表由人写，暂不生成 JSON；生成器接入后由 `cli/arkts-query.ts --build` 产出 JSON 并回写 sourceSha256，待办见 `../docs/tooling-backlog.md`。
- **sourceSha256**：暂缺（同上）。接入时按 `sha256(JSON.stringify({schema, rows}))` 计算，写入本文件头，手改 JSON 会被覆盖。
- **来源与许可**：属性语义参考 HomeTrans（MIT License, Copyright (c) 2026 HomeTrans）的 Android→HarmonyOS 属性对照文档；本表未复制其表格文本、示例代码与措辞，只参考技术事实。完整声明见文末。

字段说明：
- `compose`：Compose 修饰符或参数，可带 `.dp` / `.sp` 字面量。
- `arkui`：ArkUI 属性名或符号链，纯符号；`kind=none` 时写 `-`。
- `kind`：`modifier` | `param` | `architecture` | `none`。
- `unit`：`dp→vp` | `sp→fp` | `none`。
- `family`：`size` | `spacing` | `color` | `text` | `font` | `visibility`。
- `automation`：`measured`（ArkUI 官方属性名可核且单位换算成立）| `inferred`（需参数重排或语义降级）| `manual-only`（无等价属性，必须人工）。
- `note`：中文说明，写清依据、降级原因或坑；`kind=none` 必须写清为什么无对应。

## size · 尺寸与权重（30 条）

> 按 ../docs/ui-headroom.md §2.2 频次排序：fillMaxWidth 427、height 280、weight 240、fillMaxSize 204、size 173、width 130

| compose | arkui | kind | unit | family | automation | note |
| --- | --- | --- | --- | --- | --- | --- |
| fillMaxWidth() | width('100%') | modifier | none | size | measured | ArkUI width 接受百分比字符串，与 fillMaxWidth 占满父宽语义等价 |
| fillMaxHeight() | height('100%') | modifier | none | size | measured | 同 fillMaxWidth，方向为高度 |
| fillMaxSize() | width('100%').height('100%') | modifier | none | size | measured | 两轴同时占满，链式写出两个属性 |
| fillMaxWidth(0.5f) | width('50%') | modifier | none | size | measured | 比例占父宽换算成百分比字面量 |
| width(120.dp) | width(120) | modifier | dp→vp | size | measured | dp 与 vp 1:1 换算，数值透传，单位后缀去掉 |
| height(48.dp) | height(48) | modifier | dp→vp | size | measured | 高度方向同规则 |
| size(40.dp) | size({ width: 40, height: 40 }) | modifier | dp→vp | size | measured | ArkUI size 需对象参数，单值要展开两轴 |
| size(width = 120.dp, height = 48.dp) | size({ width: 120, height: 48 }) | modifier | dp→vp | size | measured | 双参数版直接对应对象字段 |
| weight(1f) | layoutWeight(1) | modifier | none | size | measured | Row/Column 子项权重，整数权重按比例分配 |
| weight(2f) | layoutWeight(2) | modifier | none | size | measured | 权重比 2:1 直接写成整数 |
| weight(0.5f) | layoutWeight(1) | modifier | none | size | inferred | 浮点权重 ArkUI 只认整数，需与同容器其它子项通分 |
| requiredWidth(120.dp) | width(120) | modifier | dp→vp | size | inferred | 宽高数值等价，但 required 的强约束语义丢失 |
| requiredHeight(48.dp) | height(48) | modifier | dp→vp | size | inferred | 同上，高度方向 |
| requiredSize(40.dp) | size({ width: 40, height: 40 }) | modifier | dp→vp | size | inferred | 双轴强约束降级为普通尺寸 |
| widthIn(min = 0.dp, max = 480.dp) | constraintSize({ maxWidth: 480 }) | modifier | dp→vp | size | measured | ArkUI constraintSize 承载最大宽限制 |
| heightIn(min = 32.dp, max = 64.dp) | constraintSize({ minHeight: 32, maxHeight: 64 }) | modifier | dp→vp | size | measured | 上下界一次写出 |
| sizeIn(minWidth = 40.dp, maxWidth = 120.dp) | constraintSize({ minWidth: 40, maxWidth: 120 }) | modifier | dp→vp | size | measured | 只约束宽向，高度仍由内容决定 |
| aspectRatio(1.5f) | aspectRatio(1.5) | modifier | none | size | measured | 宽高比语义一一对应，浮点型一致 |
| defaultMinSize(minWidth = 40.dp) | constraintSize({ minWidth: 40 }) | modifier | dp→vp | size | inferred | 默认最小尺寸只在未显式给宽时生效，ArkUI 无等价开关 |
| wrapContentWidth() | - | none | none | size | manual-only | ArkUI 文档未给 auto 长度，正确做法是省略 width 让内容撑开，不能写 width |
| wrapContentHeight() | - | none | none | size | manual-only | 同上，省略 height 而非填 auto |
| width(IntrinsicSize.Min) | - | none | none | size | manual-only | IntrinsicSize 依赖 Compose 测量阶段取最宽子项，ArkUI 无对应测量原语 |
| height(IntrinsicSize.Max) | - | none | none | size | manual-only | 同上，取最高子项语义无法表达 |
| height(0.dp) | height(0) | modifier | dp→vp | size | measured | 零值写法一致，用于占位或收起 |
| size(0.dp) | size({ width: 0, height: 0 }) | modifier | dp→vp | size | measured | 零尺寸占位 |
| weight(1f, fill = false) | layoutWeight(1) | modifier | none | size | inferred | fill=false 的剩余空间不填满语义无对应，只保留权重 |
| requiredWidthIn(max = 320.dp) | constraintSize({ maxWidth: 320 }) | modifier | dp→vp | size | inferred | 强约束降级为普通约束，超限时行为不同 |
| Spacer(Modifier.weight(1f)) | Blank().layoutWeight(1) | architecture | none | size | inferred | 撑开剩余空间要换成 Blank 组件加权重，不是纯修饰符改写 |
| matchParentSize() | width('100%').height('100%') | modifier | none | size | inferred | Box 内匹配父尺寸，ArkUI 用百分比近似 |
| LazyItem fillParentMaxWidth() | width('100%') | modifier | none | size | inferred | Lazy 项内比例宽度换百分比，滚动容器差异需核对 |

## spacing · 间距与偏移（26 条）

> padding 290 次居 Modifier 第二位；Container space 与 Spacer 需要换成 Blank 组件

| compose | arkui | kind | unit | family | automation | note |
| --- | --- | --- | --- | --- | --- | --- |
| padding(16.dp) | padding(16) | modifier | dp→vp | spacing | measured | 四边同值，数值直接换 vp |
| padding(horizontal = 16.dp, vertical = 8.dp) | padding({ left: 16, right: 16, top: 8, bottom: 8 }) | modifier | dp→vp | spacing | measured | ArkUI 无 axis 简写，需展开四边 |
| padding(start = 12.dp, end = 12.dp) | padding({ start: 12, end: 12 }) | modifier | dp→vp | spacing | measured | 逻辑边 start/end 同名，RTL 由系统处理 |
| padding(top = 8.dp) | padding({ top: 8 }) | modifier | dp→vp | spacing | measured | 单边写法一致 |
| padding(bottom = 12.dp) | padding({ bottom: 12 }) | modifier | dp→vp | spacing | measured | 单边底距 |
| absolutePadding(left = 16.dp) | padding({ left: 16 }) | modifier | dp→vp | spacing | measured | absolutePadding 对应物理边，不随 RTL 翻转 |
| padding(PaddingValues(16.dp)) | padding(16) | modifier | dp→vp | spacing | measured | PaddingValues 单值解包后等价 padding |
| padding(PaddingValues(horizontal = 16.dp, vertical = 8.dp)) | padding({ left: 16, right: 16, top: 8, bottom: 8 }) | modifier | dp→vp | spacing | measured | 解包成四边对象 |
| padding(24.dp) | padding(24) | modifier | dp→vp | spacing | measured | 大间距同一规则 |
| padding(0.dp) | padding(0) | modifier | dp→vp | spacing | measured | 零内边距显式声明 |
| padding(16.dp).padding(8.dp) | padding(24) | modifier | dp→vp | spacing | inferred | 叠加 padding 合并成单值，避免依赖链式顺序 |
| paddingFromBaseline(top = 4.dp) | - | none | none | spacing | manual-only | ArkUI 无基线对齐内边距，需改用 lineHeight 或显式占位撑高 |
| offset(x = 8.dp, y = 8.dp) | offset({ x: 8, y: 8 }) | modifier | dp→vp | spacing | measured | 视觉偏移不参与布局，语义一致 |
| offset(y = -4.dp) | offset({ y: -4 }) | modifier | dp→vp | spacing | measured | 负偏移合法 |
| offset(x = 0.dp) | offset({ x: 0 }) | modifier | dp→vp | spacing | measured | 归零写法 |
| absoluteOffset(x = 8.dp, y = 0.dp) | offset({ x: 8, y: 0 }) | modifier | dp→vp | spacing | inferred | absoluteOffset 不随 RTL 翻转，offset 会翻转，必要时改 position |
| Arrangement.spacedBy(8.dp) | Column({ space: 8 }) | param | dp→vp | spacing | measured | 容器构造参数承载子项间距 |
| Arrangement.spacedBy(12.dp) | Row({ space: 12 }) | param | dp→vp | spacing | measured | 同上，水平方向 |
| Arrangement.spacedBy(16.dp) | List({ space: 16 }) | param | dp→vp | spacing | measured | Lazy 列表构造参数承载项间距 |
| Arrangement.spacedBy(0.dp) | Column({ space: 0 }) | param | dp→vp | spacing | measured | 零间距显式声明 |
| Spacer(Modifier.width(8.dp)) | Blank().width(8) | architecture | dp→vp | spacing | measured | 显式占位换 Blank 组件 |
| Spacer(Modifier.height(8.dp)) | Blank().height(8) | architecture | dp→vp | spacing | measured | 垂直占位 |
| Spacer(Modifier.size(8.dp)) | Blank().size({ width: 8, height: 8 }) | architecture | dp→vp | spacing | measured | 双轴占位 |
| contentPadding = PaddingValues(16.dp) | List().contentStartOffset(16).contentEndOffset(16) | param | dp→vp | spacing | inferred | 列表内边距只能近似为首尾偏移，左右内边距需另加 padding |
| FlowRow horizontalArrangement spacedBy(8.dp) | Flex({ wrap: FlexWrap.Wrap }) | param | dp→vp | spacing | inferred | Flex 无 space 参数，需给子项加 margin 模拟间距 |
| offset(Dp.Hairline) | offset({ x: 1 }) | modifier | dp→vp | spacing | inferred | Hairline 小于 1vp，按 1 处理并记录像素偏差 |

## color · 颜色、背景与边框（23 条）

> background/alpha/border/clip/shadow 五组；色值需把 alpha 合进 AARRGGBB

| compose | arkui | kind | unit | family | automation | note |
| --- | --- | --- | --- | --- | --- | --- |
| background(Color.White) | backgroundColor(Color.White) | modifier | none | color | measured | 纯色背景换属性名，颜色枚举一致 |
| background(Color(0xFF6200EE)) | backgroundColor('#FF6200EE') | modifier | none | color | measured | ARGB 十六进制换字符串色值，通道顺序保持 AARRGGBB |
| background(Color.Transparent) | backgroundColor(Color.Transparent) | modifier | none | color | measured | 透明背景显式声明 |
| background(Color.Gray.copy(alpha = 0.2f)) | backgroundColor('#33000000') | modifier | none | color | inferred | alpha 合成进色值高字节，避免运行期算色 |
| background(Color.Black, alpha = 0.6f) | backgroundColor('#99000000') | modifier | none | color | inferred | 同上，alpha 乘 255 取整 |
| background(color = Color.Red, shape = CircleShape) | backgroundColor(Color.Red).borderRadius('50%') | modifier | none | color | inferred | 形状参数拆成独立修饰符，圆形用百分比圆角 |
| background(shape = RoundedCornerShape(50)) | backgroundColor(Color.White).borderRadius(50) | modifier | none | color | inferred | 只给形状未给颜色时仍需补色值 |
| alpha(0.5f) | opacity(0.5) | modifier | none | color | measured | 透明度取值区间一致 |
| border(1.dp, Color.Gray) | border({ width: 1, color: Color.Gray }) | modifier | dp→vp | color | measured | 边框宽度换 vp，颜色进对象 |
| border(2.dp, Color.Black, RoundedCornerShape(4.dp)) | border({ width: 2, color: Color.Black, radius: 4 }) | modifier | dp→vp | color | measured | 圆角并入 border 对象 |
| border(1.dp, Color.Gray, CircleShape) | border({ width: 1, color: Color.Gray, radius: '50%' }) | modifier | dp→vp | color | inferred | 圆形边框用百分比圆角近似 |
| border(0.dp, Color.Gray) | border({ width: 0 }) | modifier | dp→vp | color | measured | 零宽边框等价无边框 |
| clip(RoundedCornerShape(12.dp)) | borderRadius(12).clip(true) | modifier | dp→vp | color | measured | 圆角裁剪需半径加 clip 两步 |
| clip(shape) | clip(true) | modifier | none | color | inferred | 裁剪形状需先由 borderRadius 定义再开 clip |
| Modifier.clipToBounds() | clip(true) | modifier | none | color | measured | 裁剪到边界语义一致 |
| background(Brush.linearGradient(...)) | linearGradient({ angle: 90, colors: [[0, Color.Red], [1, Color.Blue]] }) | modifier | none | color | inferred | 渐变参数需重排为角度加颜色停靠点 |
| background(Brush.verticalGradient(...)) | linearGradient({ angle: 180, colors: [[0, Color.Red], [1, Color.Blue]] }) | modifier | none | color | inferred | 垂直渐变固定 180 度 |
| shadow(elevation = 4.dp) | shadow({ radius: 4, color: '#1A000000' }) | modifier | dp→vp | color | inferred | 阴影半径取 elevation，颜色需补默认半透明黑 |
| shadow(elevation = 8.dp, shape = RoundedCornerShape(8.dp)) | shadow({ radius: 8, offsetX: 0, offsetY: 4 }) | modifier | dp→vp | color | inferred | 阴影偏移无等价参数，按半径一半估并记偏差 |
| shadow(ambientColor = Color.Black) | shadow({ color: '#33000000' }) | modifier | none | color | inferred | Compose 环境光与主光源双色，ArkUI 只保留一色 |
| graphicsLayer { alpha = 0.8f } | opacity(0.8) | modifier | none | color | inferred | graphicsLayer 的 alpha 位等价于 opacity |
| background(MaterialTheme.colorScheme.primary) | backgroundColor($r('app.color.primary')) | modifier | none | color | manual-only | 主题色需先做资源映射，色值不能直译，缺资源时回退常量 |
| background(Color.Black, shape = RoundedCornerShape(8.dp)) | backgroundColor(Color.Black).borderRadius(8) | modifier | dp→vp | color | measured | 色值与圆角拆成两条属性 |

## text · 文本布局（21 条）

> maxLines/overflow/textAlign/lineHeight/decoration 等文本属性，与字号字重分开

| compose | arkui | kind | unit | family | automation | note |
| --- | --- | --- | --- | --- | --- | --- |
| Text("Hello") | Text('Hello') | param | none | text | measured | 文本内容走构造参数，引号风格不同 |
| maxLines = 1 | maxLines(1) | param | none | text | measured | 最大行数一一对应 |
| maxLines = 2 | maxLines(2) | param | none | text | measured | 两行截断 |
| maxLines = Int.MAX_VALUE | maxLines(Number.MAX_VALUE) | param | none | text | inferred | 无上限场景可用极大值，或干脆不写该属性 |
| overflow = TextOverflow.Ellipsis | textOverflow({ overflow: TextOverflow.Ellipsis }) | param | none | text | measured | 溢出策略枚举同名 |
| overflow = TextOverflow.Clip | textOverflow({ overflow: TextOverflow.Clip }) | param | none | text | measured | 裁剪策略同名 |
| overflow = TextOverflow.Visible | textOverflow({ overflow: TextOverflow.None }) | param | none | text | inferred | ArkUI 无 Visible 分支，按不裁剪处理 |
| softWrap = false | maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }) | param | none | text | inferred | 不换行用单行加省略近似，长文本会被截断 |
| textAlign = TextAlign.Center | textAlign(TextAlign.Center) | param | none | text | measured | 对齐枚举同名 |
| textAlign = TextAlign.Start | textAlign(TextAlign.Start) | param | none | text | measured | 起始对齐同名 |
| lineHeight = 20.sp | lineHeight(20) | param | sp→fp | text | measured | 行高单位换 fp |
| lineHeight = 1.2.em | - | none | none | text | manual-only | em 相对行高需按字号换算再写 fp，不能机械替换 |
| textDecoration = TextDecoration.Underline | decoration({ type: TextDecorationType.Underline }) | param | none | text | measured | 装饰线枚举名不同但语义一致 |
| textDecoration = TextDecoration.LineThrough | decoration({ type: TextDecorationType.LineThrough }) | param | none | text | measured | 删除线同名语义 |
| letterSpacing = 0.5.sp | letterSpacing(0.5) | param | sp→fp | text | measured | 字距单位换 fp |
| letterSpacing = 0.sp | letterSpacing(0) | param | sp→fp | text | measured | 零字距显式声明 |
| selectionContainer() | textSelectable(TextSelectableMode.SELECTABLE_UNFOCUSABLE) | modifier | none | text | inferred | 可选中语义近似，焦点与拖拽行为不同 |
| semantics contentDescription | accessibilityText('label') | modifier | none | text | inferred | 无障碍文本换属性名，节点层级与朗读顺序需复核 |
| basicMarquee() | textOverflow({ overflow: TextOverflow.MARQUEE }).maxLines(1) | modifier | none | text | inferred | 跑马灯需溢出策略加单行两条属性组合 |
| TextStyle(lineBreak = LineBreak.Paragraph) | wordBreak(WordBreak.NORMAL) | param | none | text | inferred | 断行策略按枚举近似，段内断行细节不同 |
| text.uppercase() | textCase(TextCase.UpperCase) | param | none | text | inferred | 大小写转换走属性而非预先改字符串 |

## font · 字号与字体（19 条）

> fontSize/fontWeight/fontFamily/fontStyle 以及自适应字号与字体特性

| compose | arkui | kind | unit | family | automation | note |
| --- | --- | --- | --- | --- | --- | --- |
| fontSize = 14.sp | fontSize(14) | param | sp→fp | font | measured | 字号单位换 fp，数值透传 |
| fontSize = 16.sp | fontSize(16) | param | sp→fp | font | measured | 正文常用字号 |
| fontSize = 12.sp | fontSize(12) | param | sp→fp | font | measured | 辅助文字字号 |
| fontSize = 24.sp | fontSize(24) | param | sp→fp | font | measured | 标题字号 |
| fontSize = 0.sp | fontSize(0) | param | sp→fp | font | measured | 零字号用于隐身占位 |
| fontWeight = FontWeight.Bold | fontWeight(FontWeight.Bold) | param | none | font | measured | 字重枚举同名 |
| fontWeight = FontWeight.Medium | fontWeight(FontWeight.Medium) | param | none | font | measured | 中黑字重同名 |
| fontWeight = FontWeight.Light | fontWeight(FontWeight.Lighter) | param | none | font | inferred | Light 对应更细的 Lighter 档，档位名不完全对齐 |
| fontWeight = FontWeight.W600 | fontWeight(FontWeight.Bold) | param | none | font | inferred | 数值字重需就近映射到枚举档 |
| fontWeight = FontWeight.W300 | fontWeight(FontWeight.Light) | param | none | font | inferred | 300 就近映射到 Light |
| fontStyle = FontStyle.Italic | fontStyle(FontStyle.Italic) | param | none | font | measured | 斜体枚举同名 |
| fontFamily = FontFamily.Monospace | fontFamily('monospace') | param | none | font | measured | 字体族以字符串传入，等宽族名一致 |
| fontFamily = FontFamily.SansSerif | fontFamily('sans-serif') | param | none | font | measured | 无衬线族名字符串 |
| fontFamily = FontFamily.Serif | fontFamily('serif') | param | none | font | measured | 衬线族名字符串 |
| fontFamily = FontFamily.Cursive | - | none | none | font | manual-only | ArkUI 无 cursive 内置族，需自备字体文件再 registerFont 挂载 |
| TextStyle(fontFeatureSettings = 'smcp') | - | none | none | font | manual-only | ArkUI 未暴露 OpenType feature 开关，小型大写字母只能换字体或改写文案 |
| TextStyle(fontSynthesis = FontSynthesis.None) | - | none | none | font | manual-only | ArkUI 无字体合成开关，缺字形时的回退行为不可控 |
| autoSize = TextAutoSize.StepBased(12.sp, 24.sp) | minFontSize(12).maxFontSize(24).heightAdaptivePolicy(TextHeightAdaptivePolicy.MAX_LINES_FIRST) | param | sp→fp | font | inferred | 自适应字号换成三条属性组合，步进策略需重算 |
| fontScale = 1.0f | - | none | none | font | manual-only | ArkUI 字号随系统字体缩放，无单节点开关，需用受控 fp 或 setFontScale 干预 |

## visibility · 可见性与层级（14 条）

> Compose 用条件渲染表达显隐，ArkUI 用 visibility 属性，二者节点生命周期不同

| compose | arkui | kind | unit | family | automation | note |
| --- | --- | --- | --- | --- | --- | --- |
| if (visible) { content } | visibility(Visibility.Visible) | modifier | none | visibility | inferred | 条件渲染换成属性控制，节点始终存在，测量与状态开销不同 |
| if (!visible) { } | visibility(Visibility.None) | modifier | none | visibility | inferred | None 不占位，等价于移出布局但不销毁节点 |
| AnimatedVisibility(visible = x) | visibility(Visibility.Hidden) | modifier | none | visibility | manual-only | 显隐动画要配 transition 或 animateTo，单条属性没有过渡效果 |
| AnimatedVisibility(visible = x, enter = fadeIn()) | visibility(Visibility.Visible).transition(TransitionEffect.OPACITY) | modifier | none | visibility | manual-only | 进出场动画需 transition 效果且时长曲线要另定 |
| AnimatedVisibility(exit = fadeOut()) | visibility(Visibility.None).transition(TransitionEffect.OPACITY) | modifier | none | visibility | manual-only | 退场动画同样依赖 transition，属性改写无法表达时序 |
| alpha(0f) 仅作隐身 | visibility(Visibility.Hidden) | modifier | none | visibility | inferred | 零透明度仍占位，Hidden 更贴合隐藏语义 |
| alpha(1f) 仅作可见 | visibility(Visibility.Visible) | modifier | none | visibility | measured | 全不透明对应可见，属性值一一对应 |
| zIndex(1f) | zIndex(1) | modifier | none | visibility | measured | 层级顺序取整，堆叠顺序一致 |
| zIndex(-1f) | zIndex(-1) | modifier | none | visibility | measured | 负层级置底 |
| enabled = false | enabled(false) | param | none | visibility | measured | 禁用态语义一致 |
| clickable(enabled = false) | hitTestBehavior(HitTestMode.None) | modifier | none | visibility | inferred | 不可点需拦命中测试，仅置灰不阻止事件 |
| clearAndSetSemantics 剔除语义 | accessibilityLevel('no') | modifier | none | visibility | manual-only | 语义剔除不等于视觉隐藏，需逐节点确认朗读影响 |
| graphicsLayer alpha = 0f | visibility(Visibility.Hidden) | modifier | none | visibility | inferred | 组合变换里的零透明度按隐藏处理，其余变换位需保留 |
| isVisible = false 自定义参数 | - | none | none | visibility | manual-only | 自定义可见性参数无框架级对应，需按调用点决定用 if 还是 visibility |

---

## 来源与许可

本表由 arkts-port 自行整理：属性语义参考 HomeTrans 的 Android→HarmonyOS UI 映射文档（MIT License, Copyright (c) 2026 HomeTrans, https://gitcode.com/SMAT/HomeTrans），未复制其表格文本、示例代码与措辞，仅参考「Android 属性 ↔ ArkUI 修饰符」的技术事实。
许可证原文留存于 out/research/hometrans/LICENSE（本地证据副本，不入库）。
如需引用本表，请同时保留上述归属与许可声明。
