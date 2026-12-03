# ATOMIC —— ArkUI Kit 原子设计分层

本目录只做**原子（atoms）/ 分子（molecules）/ 有机体（organisms）**三级，不含模板（templates）与页面（pages）。
页面级拼装由使用方在自己的 `pages/` 里完成；demo 页只是展示用，不属于组件库层级。

## 1 分层定义

| 层级 | 目录 | 定义 | 判定标准 |
|---|---|---|---|
| 原子 | `atoms/` | 单一职责、不可再拆、不组合任何分子/有机体 | 只做一件事（一个按钮、一段文字、一个图标）；props 是值 + 回调 |
| 分子 | `molecules/` | 由 2–5 个原子组合，一个明确用途 | 组合原子解决一个小场景（列表项、空状态、搜索框） |
| 有机体 | `organisms/` | 由分子/原子组合成功能区块 | 带布局与状态（顶栏、卡片、分组列表、Tab、弹层、对话框） |

## 2 依赖方向（硬约束，由 `tests/arkui-kit-layers.test.ts` 守卫）

```
theme/  ←  atoms  ←  molecules  ←  organisms
```

- `atoms`：可 import `../theme/*` 与**同层** atoms；
- `molecules`：可 import `../theme/*`、atoms、**同层** molecules；
- `organisms`：可 import `../theme/*`、atoms、molecules、**同层** organisms；
- 反向（atoms→molecules/organisms、molecules→organisms）一律违规；
- 任何一层都不许 import `demo/`、`pages/` 或仓内其他目录。

守卫测试扫描 `templates/arkui-kit/{atoms,molecules,organisms}` 下全部 `.ets` 的 import，违规会在失败信息里点名 `文件:行` 与那条 import。

## 3 组件表

### 3.1 原子 atoms

| 组件 | 文件 | props 摘要 | 状态 |
|---|---|---|---|
| `Md3Text` | `atoms/Text.ets` | `content` / `textScale`(label/body/title/headline 五档) / `tone` / `horizontalAlign` / `maxTextLines` | normal / tone 变体 |
| `Md3Icon` | `atoms/Icon.ets` | `symbol`(Resource) / `glyph`(文本字形兜底) / `iconSize` / `tone` | symbol / glyph |
| `Md3Badge` | `atoms/Badge.ets` | `count` / `maxCount` / `dot` / `tone` | hidden / dot / count / overflow |
| `Md3Divider` | `atoms/Divider.ets` | `vertical` / `insetStart` / `insetEnd` | horizontal / vertical |
| `Md3Spinner` | `atoms/Spinner.ets` | `spinnerSize`(small/large) / `tone` | small / large |
| `Md3SkeletonBar` | `atoms/SkeletonBar.ets` | `widthValue` / `barHeight` / `barRadius` | 单条占位 |
| `Md3Button` | `atoms/Button.ets` | `label` / `variant`(filled/tonal/outlined/text) / `isEnabled` / `loading` / `fullWidth` / `onTap` | normal / pressed / disabled / loading |

### 3.2 分子 molecules

| 组件 | 文件 | props 摘要 | 状态 |
|---|---|---|---|
| `Md3ListItem` | `molecules/ListItem.ets` | `title` / `subtitle` / `trailing` / `showChevron` / `showDivider` / `isEnabled` / `selected` / `onItemTap` | normal / pressed / disabled / selected |
| `Md3EmptyState` | `molecules/EmptyState.ets` | `title` / `description` / `iconText` / `actionLabel` / `compact` / `isEnabled` / `material` / `onAction` | normal / compact / withAction / disabled |
| `Md3SearchField` | `molecules/SearchField.ets` | `placeholder` / `value` / `isEnabled` / `onChange` / `onSubmit` / `onClear` | normal / focused / filled / disabled |
| `Md3CardHeader` | `molecules/CardHeader.ets` | `title` / `subtitle` / `badgeCount` / `actionLabel` / `isEnabled` / `onAction` | normal / withBadge / withAction / disabled |
| `Md3FormField` | `molecules/FormField.ets` | `label` / `value` / `placeholder` / `helper` / `error` / `isEnabled` / `onChange` | normal / focused / error / disabled |
| `Md3SegmentedControl` | `molecules/SegmentedControl.ets` | `items` / `selectedIndex` / `isEnabled` / `onSelect` | normal / selected / unselected / disabled |

### 3.3 有机体 organisms

| 组件 | 文件 | props 摘要 | 状态 |
|---|---|---|---|
| `Md3TopBar` | `organisms/TopBar.ets` | `title` / `showBack` / `backEnabled` / `elevated` / `busy` / `material` / `onBack` / `actions`(@BuilderParam) | normal / elevated / busy / disabled-back |
| `Md3Card` | `organisms/Card.ets` | `variant`(filled/elevated/outlined) / `isEnabled` / `selected` / `material` / `content`(@BuilderParam) / `onTap` | normal / pressed / disabled / selected |
| `Md3SectionList` | `organisms/SectionList.ets` | `sections`(`Md3Section[]`) / `selected` / `onItemTap` | normal / 有选中 / 空分组 |
| `Md3Tabs` | `organisms/Tabs.ets` | `tabs` / `activeIndex` / `content`(@BuilderParam) / `onTabChange` | normal / active / inactive |
| `Md3BottomSheet` | `organisms/BottomSheet.ets` | `visible` / `title` / `content`(@BuilderParam) / `onClose` | hidden / visible（面板挂 THICK 材质） |
| `Md3Dialog` | `organisms/Dialog.ets` | `visible` / `title` / `message` / `confirmLabel` / `cancelLabel` / `onConfirm` / `onCancel` | hidden / visible / confirm / cancel |

## 4 波次计划

| 波次 | 范围 | 内容 |
|---|---|---|
| wave 1（本次） | 骨架 + 三层初始组件 | 目录分层、依赖守卫、7 原子 + 6 分子 + 6 有机体、demo 三节展示 |
| wave 2 | 补原子 | Checkbox、Radio、Switch、Slider、Tooltip、IconButton、Avatar、ProgressBar、Chip |
| wave 3 | 补分子 | ListItem 变体（Avatar 版、Switch 版）、NumberStepper、DateField、Rating、Toast、Banner |
| wave 4 | 补有机体 | NavigationBar、SideSheet、SnackbarHost、Table/DataGrid、Carousel、Calendar 区块 |

每一波都沿用同一守卫：新增组件先放对层，再跑 `node --test tests/arkui-kit-layers.test.ts`。

## 5 反例（会被守卫测试抓住）

```ts
// atoms/Badge.ets
import { Md3ListItem } from '../molecules/ListItem'; // ❌ atoms 反向 import molecules
```

```
atoms/Badge.ets:8 非法 import'../molecules/ListItem'（atoms → molecules，违反依赖方向）
```
