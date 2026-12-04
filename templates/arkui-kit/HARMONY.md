# HARMONY —— 逐项能力说明

demo 页第 4 节 HARMONY（源码 `demo/HarmonyShowcase.ets`）展示 8 项 ArkUI/鸿蒙系统能力，目的是标出「系统已有、不要重复自研」的边界。
它不是组件层：不进入 `atoms/molecules/organisms`，也不参与依赖方向守卫；由 demo 页直接引用。

| # | 能力 | 对应系统组件/接口 | 与自研组件的取舍 |
|---|---|---|---|
| 1 | 系统符号 | `SymbolGlyph` + `symbolEffect`（Bounce/Pulse/Replace） | 自研 `Md3Icon` 只是 SymbolGlyph 的尺寸/色调包装 + 文本字形兜底；动效直接用系统 API，不自研 |
| 2 | 底部面板 | `bindSheet` + `SheetOptions`（`height/dragBar/title`） | 自研 `Md3BottomSheet` 是固定高度、固定内容槽的轻量实现；需要拖拽档位、系统转场、规避键盘时用 bindSheet |
| 3 | 全屏覆盖 | `bindContentCover` + `ContentCoverOptions` | 自研 `Md3Dialog` 只做居中面板；全屏页面/转场/返回键交给 bindContentCover |
| 4 | 上下文菜单 | `bindMenu` + `MenuElement[]` / `MenuOptions` | 自研没有菜单组件；菜单的锚点定位、无障碍、键盘导航由系统承担 |
| 5 | 页面跳转 | `Navigation` + `NavDestination` + `NavPathStack` | 自研组件不含路由；导航、返回栈、页面生命周期一律用系统 Navigation |
| 6 | 分段控件 | `CapsuleSegmentButtonV2` + `SegmentButtonV2Items`（API 12+ 的 advanced 组件） | 自研 `Md3SegmentedControl` 是纯 MD3 视觉、几十行实现；需要无障碍语义/指示器动画/多选时用 SegmentButtonV2 |
| 7 | 下拉刷新 | `Refresh` + `onRefreshing` | 自研 `Md3Spinner` 只负责展示；手势、判定阈值、指示器归 Refresh |
| 8 | 长列表 | `LazyForEach` + `IDataSource`（`totalCount/getData/registerDataChangeListener`） | `ForEach` 适合几十项静态数据；上百项或需要按需创建时用 LazyForEach + IDataSource |

## 使用注意

- 这些能力都依赖系统版本（`bindSheet`/`bindContentCover` 自 API 11，`SegmentButtonV2` 自 API 12、来自 `@kit.ArkUI`）。低版本工程要按 `canIUse` 或条件渲染降级。
- 与自研组件的对比不是「二选一」：自研保留 MD3 视觉一致性（token 取色），系统组件保留交互与无障碍语义；按场景挑一个，不要两套混在同一个控件里。
- 本节的样式仍走 `AppTheme`（颜色/间距/圆角），系统组件只做能力演示，不改变分层与依赖方向。
