/**
 * HarmonyShowcase —— demo 页的 HARMONY 节：8 项 ArkUI/鸿蒙系统能力示例。
 * 每项 = 一行标题 + 一句说明 + 可交互入口；取舍说明见 HARMONY.md。
 *
 * 本文件属于 demo 层（不是组件层），因此可以 import atoms/molecules/organisms；
 * 它不参与 templates/arkui-kit/{atoms,molecules,organisms} 的依赖方向守卫。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';
import { Md3Text, Md3TextScale, Md3TextTone } from '../atoms/Text';
import { Md3Button, Md3ButtonVariant } from '../atoms/Button';
import { CapsuleSegmentButtonV2, SegmentButtonV2Items } from '@kit.ArkUI';

/** LazyForEach 需要的最小 IDataSource 实现（只读、无监听通知）。 */
class DemoDataSource implements IDataSource {
  private data: string[] = [
    '惰性行 1', '惰性行 2', '惰性行 3', '惰性行 4', '惰性行 5', '惰性行 6',
    '惰性行 7', '惰性行 8', '惰性行 9', '惰性行 10', '惰性行 11', '惰性行 12'
  ];
  private listeners: DataChangeListener[] = [];

  totalCount(): number {
    return this.data.length;
  }

  getData(index: number): string {
    return this.data[index];
  }

  registerDataChangeListener(listener: DataChangeListener): void {
    if (this.listeners.indexOf(listener) < 0) {
      this.listeners.push(listener);
    }
  }

  unregisterDataChangeListener(listener: DataChangeListener): void {
    const index = this.listeners.indexOf(listener);
    if (index >= 0) {
      this.listeners.splice(index, 1);
    }
  }
}

@Component
export struct HarmonyShowcase {
  @StorageProp('md3.revision') kitThemeRevision: number = 0;
  @StorageProp('demo.sysSheet') sysSheet: boolean = false;
  @StorageProp('demo.sysCover') sysCover: boolean = false;
  @State refreshing: boolean = false;
  @State sysSegment: number = 0;

  private pathStack: NavPathStack = new NavPathStack();
  private lazyData: DemoDataSource = new DemoDataSource();

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  @Builder
  sysSheetBuilder() {
    Column({ space: AppTheme.spacing.md }) {
      Md3Text({ content: '系统 bindSheet 面板', textScale: Md3TextScale.TitleMedium, tone: Md3TextTone.OnSurface })
      Md3Text({ content: '系统负责拖拽把手、进出场动画与高度档位；自研 Md3BottomSheet 只做固定高度面板（见 HARMONY.md）。', textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.OnSurfaceVariant })
    }
    .width('100%')
    .padding(AppTheme.spacing.lg)
  }

  @Builder
  sysCoverBuilder() {
    Column({ space: AppTheme.spacing.md }) {
      Md3Text({ content: 'bindContentCover 全屏覆盖', textScale: Md3TextScale.HeadlineSmall, tone: Md3TextTone.OnSurface })
      Md3Text({ content: '系统负责全屏转场与返回键；自研 Md3Dialog 只做居中面板。', textScale: Md3TextScale.BodyMedium, tone: Md3TextTone.OnSurfaceVariant })
      Md3Button({
        label: '关闭覆盖',
        variant: Md3ButtonVariant.Filled,
        onTap: () => {
          AppStorage.setOrCreate<boolean>('demo.sysCover', false);
        }
      })
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .padding(AppTheme.spacing.xl)
    .backgroundColor(this.colors().surface)
  }

  @Builder
  navMap(name: string) {
    NavDestination() {
      Column({ space: AppTheme.spacing.md }) {
        Md3Text({ content: 'NavDestination · ' + name, textScale: Md3TextScale.TitleMedium, tone: Md3TextTone.OnSurface })
        Md3Text({ content: '返回栈由 NavPathStack 管理；返回用系统标题栏的返回箭头。', textScale: Md3TextScale.BodyMedium, tone: Md3TextTone.OnSurfaceVariant })
      }
      .padding(AppTheme.spacing.lg)
      .alignItems(HorizontalAlign.Start)
    }
    .title('详情页')
  }

  @Builder
  itemTitle(title: string, desc: string) {
    Column({ space: AppTheme.spacing.xs }) {
      Md3Text({ content: title, textScale: Md3TextScale.TitleMedium, tone: Md3TextTone.OnSurface })
      Md3Text({ content: desc, textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.OnSurfaceVariant })
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: AppTheme.spacing.xl }) {
      // 1 SymbolGlyph
      Column({ space: AppTheme.spacing.xs }) {
        this.itemTitle('1. SymbolGlyph 系统符号', '系统符号 + 颜色/字号 + symbolEffect 动效（Bounce / Replace）')
        Row({ space: AppTheme.spacing.lg }) {
          SymbolGlyph($r('sys.symbol.heart_fill'))
            .fontSize(AppTheme.spacing.xxl)
            .fontColor([this.colors().primary])
            .symbolEffect(new BounceSymbolEffect(EffectScope.WHOLE, EffectDirection.UP), true)
          SymbolGlyph($r('sys.symbol.open_sidebar'))
            .fontSize(AppTheme.spacing.xxl)
            .fontColor([this.colors().onSurfaceVariant])
            .symbolEffect(new PulseSymbolEffect(), true)
          SymbolGlyph($r('sys.symbol.checkmark'))
            .fontSize(AppTheme.spacing.xxl)
            .fontColor([this.colors().tertiary])
            .symbolEffect(new ReplaceSymbolEffect(EffectScope.WHOLE), true)
        }
        .width('100%')
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)

      // 2 bindSheet
      Column({ space: AppTheme.spacing.xs }) {
        this.itemTitle('2. bindSheet 底部面板', '系统自带拖拽把手/进出场动画；与自研 Md3BottomSheet 并存对比')
        Row() {
          Md3Text({ content: '打开系统面板', textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.Primary })
        }
        .padding(AppTheme.spacing.md)
        .backgroundColor(this.colors().surfaceContainerHigh)
        .borderRadius(AppTheme.radius.full)
        .onClick(() => {
          AppStorage.setOrCreate<boolean>('demo.sysSheet', true);
        })
        .bindSheet(this.sysSheet, this.sysSheetBuilder, {
          height: SheetSize.MEDIUM,
          dragBar: true,
          title: { title: '系统 bindSheet' }
        })
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)

      // 3 bindContentCover
      Column({ space: AppTheme.spacing.xs }) {
        this.itemTitle('3. bindContentCover 全屏覆盖', '系统全屏转场 + 返回键；自研 Md3Dialog 只做居中面板')
        Row() {
          Md3Text({ content: '打开全屏覆盖', textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.Primary })
        }
        .padding(AppTheme.spacing.md)
        .backgroundColor(this.colors().surfaceContainerHigh)
        .borderRadius(AppTheme.radius.full)
        .onClick(() => {
          AppStorage.setOrCreate<boolean>('demo.sysCover', true);
        })
        .bindContentCover(this.sysCover, this.sysCoverBuilder, { modalTransition: ModalTransition.DEFAULT })
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)

      // 4 bindMenu
      Column({ space: AppTheme.spacing.xs }) {
        this.itemTitle('4. bindMenu 上下文菜单', '点一下弹出系统菜单；自研没有菜单组件，避免重复实现')
        Row() {
          Md3Text({ content: '点我弹出菜单', textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.Primary })
        }
        .padding(AppTheme.spacing.md)
        .backgroundColor(this.colors().surfaceContainerHigh)
        .borderRadius(AppTheme.radius.full)
        .bindMenu([
          { value: '重命名', action: () => {} },
          { value: '分享', action: () => {} },
          { value: '删除', action: () => {} }
        ])
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)

      // 5 Navigation + NavDestination
      Column({ space: AppTheme.spacing.xs }) {
        this.itemTitle('5. Navigation + NavDestination', '页面跳转与返回栈；自研没有路由层，导航交给系统')
        Navigation(this.pathStack) {
          Column({ space: AppTheme.spacing.sm }) {
            Md3Text({ content: '点下面按钮 push 一个 NavDestination；返回箭头由系统标题栏提供。', textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.OnSurfaceVariant })
            Md3Button({
              label: '进入详情页',
              variant: Md3ButtonVariant.Tonal,
              onTap: () => {
                this.pathStack.pushPath({ name: 'detail' });
              }
            })
          }
          .padding(AppTheme.spacing.md)
          .alignItems(HorizontalAlign.Start)
        }
        .mode(NavigationMode.Stack)
        .navDestination(this.navMap)
        .height(AppTheme.spacing.xxl * 6)
        .width('100%')
        .borderRadius(AppTheme.radius.lg)
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)

      // 6 SegmentButtonV2
      Column({ space: AppTheme.spacing.xs }) {
        this.itemTitle('6. SegmentButtonV2 分段控件', '系统分段按钮（选中指示/无障碍内建）；与自研 Md3SegmentedControl 并存对比')
        CapsuleSegmentButtonV2({
          items: new SegmentButtonV2Items([{ text: '系统分段' }, { text: '对比自研' }, { text: '第三项' }]),
          selectedIndex: this.sysSegment,
          $selectedIndex: (index: number) => {
            this.sysSegment = index;
          }
        })
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)

      // 7 Refresh
      Column({ space: AppTheme.spacing.xs }) {
        this.itemTitle('7. Refresh 下拉刷新', '系统下拉刷新手势与指示器；在下面区域向下拖')
        Refresh({ refreshing: $$this.refreshing }) {
          Column({ space: AppTheme.spacing.xs }) {
            Md3Text({ content: '下拉触发 onRefreshing，700ms 后复位', textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.OnSurfaceVariant })
            Md3Text({ content: '自研 Loading 只是展示，不接手势；刷新语义交给系统 Refresh', textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.OnSurfaceVariant })
          }
          .width('100%')
          .padding(AppTheme.spacing.md)
          .alignItems(HorizontalAlign.Start)
        }
        .height(AppTheme.spacing.xxl * 5)
        .width('100%')
        .onRefreshing(() => {
          setTimeout(() => {
            this.refreshing = false;
          }, 700);
        })
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)

      // 8 LazyForEach
      Column({ space: AppTheme.spacing.xs }) {
        this.itemTitle('8. LazyForEach 长列表', '配 IDataSource 最小实现；只在滚动到视口时创建子项，适合长列表')
        List({ space: AppTheme.spacing.xs }) {
          LazyForEach(this.lazyData, (item: string) => {
            ListItem() {
              Md3Text({ content: item, textScale: Md3TextScale.BodyMedium, tone: Md3TextTone.OnSurface })
            }
            .width('100%')
            .height(AppTheme.spacing.xxl + AppTheme.spacing.sm)
            .padding({ left: AppTheme.spacing.md, right: AppTheme.spacing.md })
            .backgroundColor(this.colors().surfaceContainer)
            .borderRadius(AppTheme.radius.md)
          }, (item: string) => item)
        }
        .height(AppTheme.spacing.xxl * 8)
        .width('100%')
        .edgeEffect(EdgeEffect.Spring)
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }
}
