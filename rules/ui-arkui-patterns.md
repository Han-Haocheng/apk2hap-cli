# UI 单元 → ArkUI 内置组件整体替换模板（ui-arkui-patterns）

[文档索引](README.md)

> 口径：本文是**页面级**整体替换模板——按「这一屏属于哪种页面」选模式，用 ArkUI 内置组件的组合搭骨架；不逐组件、逐属性对齐。
> 分工：`rules/ui-component-contracts.md` 是**组件级**契约（单组件怎么填），本文是**页面级**模板（整页怎么搭）；属性改写查 `rules/ui-props-mapping.md`，不重抄。
> 模板不先做：页面行里 56.9% 是调用本项目自定义组件，模板最多覆盖 43.1%；**必须先完成 Top50 组件重写，模板才有稳定槽位**。

## 聚类实测（231 页 → 9 模式）

- 9 个模式覆盖 **222 页（96.1%）**，其中 **7 个机械模板覆盖 208 页（90.0%）**，2 个专用模式（自绘画布 9 页、播放器 5 页）不能一键产出。
- 未覆盖 9 页（3.9%）：ReplaceEditScreen 表单编辑器、PageKeySheet 键位表单、CoverPage 封面画布、ReaderBookTocPage、OnboardingScreen 等——逐页无稳定槽位，不设模板。
- 生成上限：框架 7.8% + 状态接线 5.7% + 括号骨架 12.1% ≈ **25.6%** 页面行；**逻辑行 17.2% 仍需人写**。

## 用法（agent 执行顺序）

1. 先判定这一屏属于 9 个模式中的哪一个（看识别特征与实测规模），再检查「前置依赖」是否已全部重写。
2. 前置依赖没齐 → 先做组件（`rules/ui-component-contracts.md`），**不要先套模板**：否则会把组件调用内联进骨架，返工面放大。
3. 依赖齐了再复制骨架，把「槽位」逐项替换成已重写组件；逻辑行（17.2%）按页人工补，不要塞进模板。
4. 交付前过验收点；「已知不可整体替换」与「不生成」项必须原样带进交付说明。

## 模式总览

| # | 模式 | 页数 | 代码行 | 自定义占比 | 可生成 | ArkUI 组合 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 页面壳 / 路由委托 | 82 | 2,792 | 31.3% | 是 | Column（或 Stack）+ 状态装配区 + 单次内容组件调用；**不套 Navigation 顶栏**，壳层不持有 UI 结构 |
| 2 | 列表浏览页 | 39 | 6,936 | 61.0% | 是 | Column + 自定义 TopBar（Row）+ List/Grid + ForEach 或 LazyForEach + LoadingProgress 空态 |
| 3 | 设置项列表页 | 27 | 6,608 | 74.1% | 是 | List + ListItem（每行一个已重写的设置行组件）+ Divider（或 List.divider）；分组标题用独立 ListItem |
| 4 | Tab 分页容器 | 21 | 4,968 | 55.1% | 是 | Tabs + TabContent + 每页一个列表壳（复用列表浏览页的骨架）+ barMode(BarMode.Scrollable) |
| 5 | 弹层宿主页 | 20 | 2,686 | 54.9% | 是 | 宿主页面（列表或详情骨架）+ bindSheet（半模态）或 CustomDialogController（弹窗）挂载 |
| 6 | 详情滚动页 | 10 | 832 | 56.1% | 是 | Column + 自定义 TopBar + Scroll + Column 卡片 + 底部操作区 |
| 7 | 搜索页 | 9 | 2,450 | 51.7% | 是 | Column + Search（内置）或 SearchBar 重写件 + List（复用列表浏览页骨架） |
| 8 | 自绘 / 阅读画布（专用，不生成） | 9 | 746 | 13.4% | 否（专用） | **不生成**：只能人工搭外壳（Stack + Canvas + PanGesture），正文渲染必须原生自绘或接排版库 |
| 9 | 播放器页（专用，不生成） | 5 | 560 | 32.9% | 否（专用） | **不生成**：媒体栈（AVPlayer）+ 歌词同步 + morph 动画均需人工选型与调试 |

### 模式 1：页面壳 / 路由委托

> 实测：82 页 / 2,792 行 / 自定义占比 31.3%（机械模板）

| 字段 | 值 |
| --- | --- |
| 识别特征（Compose 侧） | 无顶栏容器；状态装配（63%）+ 一次内容组件调用；页面本身几乎不含布局 |
| 整体替换（ArkUI 组合） | Column（或 Stack）+ 状态装配区 + 单次内容组件调用；**不套 Navigation 顶栏**，壳层不持有 UI 结构 |
| 槽位（slot） | 内容槽位 ← 该页委托的内容组件（如 ListPageContent / DetailContent）；状态装配区 ← ViewModel 字段到 @State 的映射，无 UI 槽 |
| 前置依赖 | 仅需被委托的内容组件已重写；本模式本身没有组件级前置（壳越薄越好） |
| 骨架代码 | 见下方 ets 代码块（只保留结构，业务字段留空） |
| 状态与数据接入 | 状态装配全部落在壳层：@State 承接一次性数据，跨页共享用 AppStorageV2；壳层不持有列表数据源 |
| 必填样式 | `fillMaxWidth()`、`fillMaxSize()`、`padding(16.dp)`、`size(40.dp)` |
| 验收点 | 1. 编译通过，壳层只有一个内容调用点；2. 状态装配完成后内容组件能渲染；3. 壳层不含顶栏与列表结构（grep 无 List/Tabs）；4. 内容组件替换时壳层无需改动 |
| 已知不可整体替换的部分 | 状态装配逻辑（63% 行）无法模板化：它依赖 ViewModel 字段映射，需按页人工接线 |

```ets
@Entry
@Component
struct ShellPage {
  @State private ready: boolean = false
  @Builder
  contentSlot() {
    Column() {
      Text('内容槽位：由已重写的内容组件填充').fontSize(14)
    }
  }
  build() {
    Column() {
      if (this.ready) {
        this.contentSlot()
      }
    }
    .width('100%')
    .height('100%')
  }
}
```

### 模式 2：列表浏览页

> 实测：39 页 / 6,936 行 / 自定义占比 61.0%（机械模板）

| 字段 | 值 |
| --- | --- |
| 识别特征（Compose 侧） | AppScaffold + LazyColumn / LazyVerticalGrid + TopBarActionButton |
| 整体替换（ArkUI 组合） | Column + 自定义 TopBar（Row）+ List/Grid + ForEach 或 LazyForEach + LoadingProgress 空态 |
| 槽位（slot） | 顶栏槽 ← TopBar / AppTopBar + TopBarActionButton；行槽 ← 已重写的行组件（TextCard / NormalCard / 封面卡）；空态槽 ← EmptyMessage |
| 前置依赖 | AppScaffold、TopBar / AppTopBar、TopBarActionButton、行组件（TextCard、NormalCard、CoilBookCover）、EmptyMessage |
| 骨架代码 | 见下方 ets 代码块（只保留结构，业务字段留空） |
| 状态与数据接入 | 列表数据放 IDataSource 实现或 @State 数组；分页游标在数据源内；空态/加载态用两个 @State 布尔位 |
| 必填样式 | `Arrangement.spacedBy(8.dp)`、`padding(16.dp)`、`height(48.dp)`、`size(40.dp)`、`maxLines = 1`、`weight(1f)` |
| 验收点 | 1. 编译通过，顶栏 + 列表两段结构正确；2. 空数据时显示空态槽，不白屏；3. 列表可滚动且行高一致；4. 换行组件（TextCard → NormalCard）时只改行槽 |
| 已知不可整体替换的部分 | 分页协议与滚动位置恢复；行内业务排版（61% 自定义行） |

```ets
@Entry
@Component
struct ListBrowsePage {
  @State private rows: string[] = []
  @State private loading: boolean = true
  @Builder
  topBarSlot() {
    Row() {
      Text('标题').fontSize(16)
    }
    .width('100%')
    .height(48)
    .padding({ left: 16, right: 16 })
  }
  @Builder
  rowSlot(item: string) {
    Text(item).width('100%').padding(16)
  }
  build() {
    Column() {
      this.topBarSlot()
      if (this.loading) {
        LoadingProgress().width(48).height(48)
      } else {
        List({ space: 8 }) {
          ForEach(this.rows, (item: string) => {
            ListItem() {
              this.rowSlot(item)
            }
          }, (item: string) => item)
        }
        .layoutWeight(1)
        .width('100%')
      }
    }
    .width('100%')
    .height('100%')
  }
}
```

### 模式 3：设置项列表页

> 实测：27 页 / 6,608 行 / 自定义占比 74.1%（机械模板）

| 字段 | 值 |
| --- | --- |
| 识别特征（Compose 侧） | LazyColumn 堆叠 SearchableSetting / ClickableSettingItem / SwitchSettingItem / SliderSettingItem / DropdownListSettingItem |
| 整体替换（ArkUI 组合） | List + ListItem（每行一个已重写的设置行组件）+ Divider（或 List.divider）；分组标题用独立 ListItem |
| 槽位（slot） | 每行槽 ← SearchableSetting / ClickableSettingItem / SwitchSettingItem / SliderSettingItem / DropdownListSettingItem；分组标题槽 ← SectionTitle；拼接分割线 ← SplicedColumnGroup |
| 前置依赖 | SettingItem 家族必须全部先重写：ClickableSettingItem、SwitchSettingItem、SliderSettingItem、DropdownListSettingItem、SearchableSetting、SectionTitle、SplicedColumnGroup |
| 骨架代码 | 见下方 ets 代码块（只保留结构，业务字段留空） |
| 状态与数据接入 | 设置值按项拆成多个 @State 或统一 @ObservedV2 配置对象；持久化走 preferences，页面只读快照 |
| 必填样式 | `padding(horizontal = 16.dp, vertical = 8.dp)`、`height(48.dp)`、`fontSize = 16.sp`、`fontSize = 12.sp`、`background(Color.White)` |
| 验收点 | 1. 编译通过，设置项按分组排列；2. 开关/滑块/下拉各自可交互且回调触发；3. 相邻两项之间只有一条分割线；4. 增删一种设置行只改行槽与数据源 |
| 已知不可整体替换的部分 | 设置项内部的复合布局（74.1% 自定义行）、搜索过滤、分组吸顶 |

```ets
@Entry
@Component
struct SettingListPage {
  @State private items: string[] = []
  @Builder
  settingRowSlot(item: string) {
    Row() {
      Text(item).fontSize(16)
      Blank()
      Toggle({ type: ToggleType.Switch, isOn: false })
    }
    .width('100%')
    .height(48)
    .padding({ left: 16, right: 16 })
  }
  build() {
    List() {
      ForEach(this.items, (item: string) => {
        ListItem() {
          this.settingRowSlot(item)
        }
      }, (item: string) => item)
    }
    .divider({ strokeWidth: 1 })
    .width('100%')
  }
}
```

### 模式 4：Tab 分页容器

> 实测：21 页 / 4,968 行 / 自定义占比 55.1%（机械模板）

| 字段 | 值 |
| --- | --- |
| 识别特征（Compose 侧） | Pager + Tab + 每页一个列表（Pager 与 TabRow 联动） |
| 整体替换（ArkUI 组合） | Tabs + TabContent + 每页一个列表壳（复用列表浏览页的骨架）+ barMode(BarMode.Scrollable) |
| 槽位（slot） | 页内容槽 ← 列表浏览页模板（模式 2）的实例；页签标题槽 ← Tab 标签数组（数据驱动，不写死） |
| 前置依赖 | 列表浏览页模板所需组件（TopBar / 行组件 / EmptyMessage）先就位 |
| 骨架代码 | 见下方 ets 代码块（只保留结构，业务字段留空） |
| 状态与数据接入 | 当前页签 index @State；每页各自维护数据源，首次进入才加载（避免一次性拉全部） |
| 必填样式 | `fillMaxWidth()`、`weight(1f)`、`padding(start = 12.dp, end = 12.dp)`、`fontSize = 14.sp` |
| 验收点 | 1. 编译通过，页签可切换且内容对应；2. 页签横向可滚动；3. 切页不重建整页（数据源留在 TabContent 内）；4. 每页的列表独立滚动 |
| 已知不可整体替换的部分 | 页签与列表滚动联动、切换动画曲线、跨页签共享滚动位置 |

```ets
@Entry
@Component
struct TabPages {
  @State private index: number = 0
  build() {
    Tabs({ barPosition: BarPosition.Start, index: this.index }) {
      TabContent() {
        List() {}.width('100%').layoutWeight(1)
      }.tabBar('页一')
      TabContent() {
        List() {}.width('100%').layoutWeight(1)
      }.tabBar('页二')
    }
    .barMode(BarMode.Scrollable)
    .onChange((index: number) => { this.index = index })
    .width('100%')
    .height('100%')
  }
}
```

### 模式 5：弹层宿主页

> 实测：20 页 / 2,686 行 / 自定义占比 54.9%（机械模板）

| 字段 | 值 |
| --- | --- |
| 识别特征（Compose 侧） | 列表/详情 + AppAlertDialog / AppModalBottomSheet 挂载点（宿主页承载弹层触发与关闭） |
| 整体替换（ArkUI 组合） | 宿主页面（列表或详情骨架）+ bindSheet（半模态）或 CustomDialogController（弹窗）挂载 |
| 槽位（slot） | 宿主内容槽 ← 模式 2 / 模式 6 的骨架；弹层内容槽 ← AppAlertDialog / AppModalBottomSheet 重写后的组件；按钮行槽 ← ConfirmDismissButtonsRow |
| 前置依赖 | AppAlertDialog、AppModalBottomSheet、ConfirmDismissButtonsRow、OptionCard（半模态内选项） |
| 骨架代码 | 见下方 ets 代码块（只保留结构，业务字段留空） |
| 状态与数据接入 | show 用双向绑定布尔（$$）；弹层内数据由宿主传入；关闭回调里清临时状态 |
| 必填样式 | `padding(horizontal = 16.dp, vertical = 8.dp)`、`Arrangement.spacedBy(12.dp)`、`height(48.dp)`、`background(Color.White)`、`clip(RoundedCornerShape(12.dp))` |
| 验收点 | 1. 编译通过，点按钮弹出半模态或弹窗；2. 下拉/返回键/点遮罩都能关闭并回调一次；3. 宿主列表滚动不受弹层影响；4. 弹层内容替换时只改弹层槽 |
| 已知不可整体替换的部分 | 多 detent 档位、玻璃背板、弹层间互斥与队列（多弹层同时打开的仲裁） |

```ets
@Entry
@Component
struct OverlayHostPage {
  @State private showSheet: boolean = false
  @Builder
  sheetContentSlot() {
    Column({ space: 12 }) {
      Text('弹层内容槽位').fontSize(16)
      Button('关闭').onClick(() => { this.showSheet = false })
    }
    .padding(16)
  }
  build() {
    Column() {
      List() {}.layoutWeight(1).width('100%')
      Button('打开弹层')
        .onClick(() => { this.showSheet = true })
        .bindSheet($$this.showSheet, this.sheetContentSlot(), {
          height: SheetSize.MEDIUM,
          dragBar: true,
        })
    }
    .width('100%')
    .height('100%')
  }
}
```

### 模式 6：详情滚动页

> 实测：10 页 / 832 行 / 自定义占比 56.1%（机械模板）

| 字段 | 值 |
| --- | --- |
| 识别特征（Compose 侧） | AppScaffold + TopBar + verticalScroll + 卡片堆叠 |
| 整体替换（ArkUI 组合） | Column + 自定义 TopBar + Scroll + Column 卡片 + 底部操作区 |
| 槽位（slot） | 顶栏槽 ← TopBar；卡片槽 ← TextCard / NormalCard / GlassCard；底部操作槽 ← ConfirmDismissButtonsRow |
| 前置依赖 | TopBar、TextCard / NormalCard / GlassCard、ConfirmDismissButtonsRow |
| 骨架代码 | 见下方 ets 代码块（只保留结构，业务字段留空） |
| 状态与数据接入 | 详情数据 @State；底部按钮可用性由内容派生；返回用 NavPathStack.pop |
| 必填样式 | `fontSize = 24.sp`、`fontWeight = FontWeight.Bold`、`lineHeight = 20.sp`、`padding(16.dp)`、`Arrangement.spacedBy(12.dp)`、`weight(1f)` |
| 验收点 | 1. 编译通过，内容超屏时只滚动内容区；2. 卡片之间间距一致；3. 底部操作区固定不随滚动；4. 卡片类型替换只改卡片槽 |
| 已知不可整体替换的部分 | 沉浸式顶栏、折叠 AppBar、卡片内富文本 |

```ets
@Entry
@Component
struct DetailScrollPage {
  @Builder
  topBarSlot() {
    Row() {
      Text('详情').fontSize(16)
    }
    .width('100%')
    .height(48)
    .padding({ left: 16, right: 16 })
  }
  @Builder
  cardSlot() {
    Column() {
      Text('卡片内容槽位').fontSize(14)
    }
    .width('100%')
    .padding(16)
  }
  build() {
    Column() {
      this.topBarSlot()
      Scroll() {
        Column({ space: 12 }) {
          this.cardSlot()
        }
        .width('100%')
        .padding(16)
      }
      .layoutWeight(1)
      .width('100%')
    }
    .width('100%')
    .height('100%')
  }
}
```

### 模式 7：搜索页

> 实测：9 页 / 2,450 行 / 自定义占比 51.7%（机械模板）

| 字段 | 值 |
| --- | --- |
| 识别特征（Compose 侧） | 顶栏搜索框（SearchBar）+ 结果列表，与列表浏览页同构 |
| 整体替换（ArkUI 组合） | Column + Search（内置）或 SearchBar 重写件 + List（复用列表浏览页骨架） |
| 槽位（slot） | 搜索框槽 ← SearchBar（若保留自定义搜索栏）；结果行槽 ← 列表行组件；空态槽 ← EmptyMessage |
| 前置依赖 | 列表浏览页模板所需组件；若保留自定义搜索栏则 SearchBar 也必须先重写 |
| 骨架代码 | 见下方 ets 代码块（只保留结构，业务字段留空） |
| 状态与数据接入 | 关键词 @State；防抖用 setTimeout 句柄；历史记录走 preferences |
| 必填样式 | `padding(16.dp)`、`fillMaxWidth()`、`maxLines = 1`、`overflow = TextOverflow.Ellipsis`、`height(48.dp)` |
| 验收点 | 1. 编译通过，输入触发 onChange；2. 有/无结果分别渲染列表与空态；3. 长关键词不撑破输入框；4. 提交与实时输入两条路径都能出结果 |
| 已知不可整体替换的部分 | 关键词高亮（Text + Span 组合）、搜索历史下拉、语音搜索 |

```ets
@Entry
@Component
struct SearchPage {
  @State private keyword: string = ''
  @State private rows: string[] = []
  build() {
    Column() {
      Search({ placeholder: '搜索' })
        .width('100%')
        .onChange((value: string) => { this.keyword = value })
      List() {
        ForEach(this.rows, (row: string) => {
          ListItem() {
            Text(row).width('100%').padding(16)
          }
        }, (row: string) => row)
      }
      .layoutWeight(1)
      .width('100%')
    }
    .width('100%')
    .height('100%')
  }
}
```

### 模式 8：自绘 / 阅读画布（专用，不生成）

> 实测：9 页 / 746 行 / 自定义占比 13.4%（专用，不生成）

| 字段 | 值 |
| --- | --- |
| 识别特征（Compose 侧） | Canvas / drawBehind + 翻页栈；排版与绘制在画布内完成 |
| 整体替换（ArkUI 组合） | **不生成**：只能人工搭外壳（Stack + Canvas + PanGesture），正文渲染必须原生自绘或接排版库 |
| 槽位（slot） | 外壳槽（人工）：Stack 容器 + Canvas 节点 + 底部进度条；正文槽不设模板——排版结果不是组件 |
| 前置依赖 | 无可复用组件前置；依赖排版引擎选型（自研绘制 / 三方排版库）与字体资源 |
| 骨架代码 | **不生成**：本模式无骨架，人工做法见「已知不可整体替换」 | |
| 状态与数据接入 | 页码与进度 @State；正文与排版结果不进状态（属渲染层）；翻页手势用 PanGesture 自行接 |
| 必填样式 | `fillMaxSize()`、`padding(16.dp)`、`fontSize = 12.sp`、`zIndex(1f)` |
| 验收点 | 1. 人工验收：外壳能显示 Canvas 与进度条；2. 翻页/缩放手势能接到；3. 退出全屏后布局复原；4. 本模式不得出现在自动生成产物里 |
| 已知不可整体替换的部分 | 整页不生成：文字排版（断行/标点挤压/分栏）、翻页动画、双指缩放、书签定位——必须原生自绘或接排版库 |

### 模式 9：播放器页（专用，不生成）

> 实测：5 页 / 560 行 / 自定义占比 32.9%（专用，不生成）

| 字段 | 值 |
| --- | --- |
| 识别特征（Compose 侧） | 播放器 + 歌词/封面 morph 动画 + Slider 进度 |
| 整体替换（ArkUI 组合） | **不生成**：媒体栈（AVPlayer）+ 歌词同步 + morph 动画均需人工选型与调试 |
| 槽位（slot） | 外壳槽（人工）：封面区 / 歌词区 / 控制条三段；封面 morph 与歌词行不设模板 |
| 前置依赖 | 无可复用组件前置；依赖 @ohos.multimedia.media 能力与歌词解析实现 |
| 骨架代码 | **不生成**：本模式无骨架，人工做法见「已知不可整体替换」 | |
| 状态与数据接入 | 播放状态、进度、歌词索引三个 @State；音频会话由 media 模块持有，不进状态 |
| 必填样式 | `fillMaxSize()`、`padding(16.dp)`、`fontSize = 12.sp` |
| 验收点 | 1. 人工验收：能起播并更新进度；2. 歌词随播放位置滚动；3. 封面 morph 动画不撕裂；4. 本模式不得出现在自动生成产物里 |
| 已知不可整体替换的部分 | 整页不生成：解码/播放控制、歌词时间轴、封面 morph 动画、后台播放与通知栏控制 |

## 顺序声明（必须先组件、后模板）

- **第一步**：完成 Top50 组件重写（`rules/ui-component-contracts.md`）——SettingItem 家族、AppScaffold / TopBar / TopBarActionButton、AppAlertDialog、AppModalBottomSheet、TextCard / NormalCard、EmptyMessage、SearchBar 等。
- **第二步**：再套本文件的页面模板，模板只提供**框架（7.8%）+ 状态接线（5.7%）+ 括号骨架（12.1%）≈ 25.6%** 的页面行。
- **第三步**：**逻辑行（17.2%）仍需人写**；模板不提供业务逻辑，也不替组件做内部实现。
- 反例（禁止）：先套模板再把组件调用内联进骨架——页面行 56.9% 是自定义组件调用，内联后组件一改就要全页返工。

## 与 ui-component-contracts.md 的分工

- 页面级（本文件）：决定这一屏用哪种 ArkUI 组合、槽位在哪、前置依赖是否就绪、整页验收点。
- 组件级（`rules/ui-component-contracts.md`）：决定单个组件（AppText / AppAlertDialog / ClickableSettingItem 等）怎么重写、props 怎么落、单组件验收点。
- 属性级（`rules/ui-props-mapping.md`）：Compose 修饰符 → ArkUI 属性，本文件只引用不重抄。
- 顺序：组件契约 → 页面模板 → 逻辑行人工补；三者不可倒序。
