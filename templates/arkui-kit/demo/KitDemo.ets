/**
 * KitDemo —— 原子设计分层的展示页：ATOMS / MOLECULES / ORGANISMS 三节。
 *
 * 两个真机踩坑（已修复，勿回退）：
 *   1. @Builder 里不要调 this.xxx() —— this 绑定不可靠，点击即 TypeError；
 *   2. 主题切换要能刷新：颜色必须经 this.colors() 读取 @StorageProp 版本号建立依赖，
 *      静态 AppTheme.color 不足以触发重建；@Builder 里不能 this.colors()，所以把颜色/文案当参数传入，
 *      或只用「自己带 @StorageProp 的子组件」渲染。
 */
import { AppTheme, Md3ColorScheme, Md3ThemeMode } from '../theme/AppTheme';
import { AppMaterial, MaterialRole } from '../theme/AppMaterial';
import { Md3Text, Md3TextScale, Md3TextTone } from '../atoms/Text';
import { Md3Icon } from '../atoms/Icon';
import { Md3Badge } from '../atoms/Badge';
import { Md3Divider } from '../atoms/Divider';
import { Md3Spinner, Md3SpinnerSize } from '../atoms/Spinner';
import { Md3SkeletonBar } from '../atoms/SkeletonBar';
import { Md3Button, Md3ButtonVariant } from '../atoms/Button';
import { Md3ListItem } from '../molecules/ListItem';
import { Md3EmptyState } from '../molecules/EmptyState';
import { Md3SearchField } from '../molecules/SearchField';
import { Md3CardHeader } from '../molecules/CardHeader';
import { Md3FormField } from '../molecules/FormField';
import { Md3SegmentedControl } from '../molecules/SegmentedControl';
import { Md3TopBar } from '../organisms/TopBar';
import { Md3Card, Md3CardVariant } from '../organisms/Card';
import { Md3SectionList, Md3Section } from '../organisms/SectionList';
import { Md3Tabs } from '../organisms/Tabs';
import { Md3BottomSheet } from '../organisms/BottomSheet';
import { Md3Dialog } from '../organisms/Dialog';
import { HarmonyShowcase } from './HarmonyShowcase';

/** 顶栏主题切换：自带 @StorageProp，切主题后自己刷新文案。 */
@Component
struct KitThemeToggle {
  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  build() {
    Md3Button({
      label: AppTheme.isDark ? 'Light' : 'Dark',
      variant: Md3ButtonVariant.Text,
      onTap: () => {
        AppTheme.setMode(AppTheme.isDark ? Md3ThemeMode.Light : Md3ThemeMode.Dark);
      }
    })
  }
}

/**
 * 卡片正文：只用原子组合，自带 @StorageProp 保证切主题刷新。
 * 注意：routeName 参数演示了 molecules/organisms 不能反向 import 的边界——
 * 这里属于 demo 层，可以随意用三层组件。
 */
@Component
struct KitCardBody {
  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  build() {
    Column({ space: AppTheme.spacing.sm }) {
      Md3Text({ content: '本周回顾', textScale: Md3TextScale.TitleMedium, tone: Md3TextTone.OnSurface })
      Md3Text({ content: '你记录了 12 条语音，自动合并 4 条。', textScale: Md3TextScale.BodyMedium, tone: Md3TextTone.OnSurfaceVariant })
      Md3Button({
        label: '查看明细',
        variant: Md3ButtonVariant.Tonal,
        onTap: () => {
          const opened: boolean = AppStorage.get<boolean>('demo.detailOpen') ?? false;
          AppStorage.setOrCreate<boolean>('demo.detailOpen', !opened);
        }
      })
    }
    .alignItems(HorizontalAlign.Start)
  }
}

/** 材质对照卡片正文。 */
@Component
struct KitMaterialBody {
  @Prop heading: string = '';
  @Prop caption: string = '';
  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  build() {
    Column({ space: AppTheme.spacing.xs }) {
      Md3Text({ content: this.heading, textScale: Md3TextScale.TitleMedium, tone: Md3TextTone.OnSurface })
      Md3Text({ content: this.caption, textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.OnSurfaceVariant })
    }
    .alignItems(HorizontalAlign.Start)
  }
}

@Entry
@Component
struct KitDemo {
  @StorageProp('md3.revision') kitThemeRevision: number = 0;
  @State selectedItem: number = 0;
  @State query: string = '';
  @State formValue: string = '';
  @State segment: number = 0;
  @State tabSelected: number = 0;
  @State sheetOpen: boolean = false;
  @State dialogOpen: boolean = false;

  private items: string[] = ['语音记录 · 12:40', '离线缓存已更新', '发现 3 个待合并条目'];
  private subtitles: string[] = ['已转写 1 分 12 秒', '共 24 MB，可离线使用', '点按合并为一个条目'];
  private segments: string[] = ['全部', '进行中', '已完成'];
  private tabs: string[] = ['概览', '明细', '设置'];
  private sections: Md3Section[] = [
    { title: '今天', items: ['语音记录 · 12:40', '离线缓存已更新'] },
    { title: '更早', items: ['发现 3 个待合并条目'] }
  ];

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  @Builder
  sectionTitle(text: string, color: string) {
    Md3Text({ content: text, textScale: Md3TextScale.HeadlineSmall, tone: Md3TextTone.OnSurface })
  }

  @Builder
  topActions() {
    KitThemeToggle()
  }

  @Builder
  cardBody() {
    KitCardBody()
  }

  @Builder
  matRegular() {
    KitMaterialBody({ heading: 'REGULAR', caption: 'surface 角色 · 默认厚度' })
  }

  @Builder
  matThick() {
    KitMaterialBody({ heading: 'THICK', caption: 'raised 角色 · 强模糊' })
  }

  @Builder
  matUltraThin() {
    KitMaterialBody({ heading: 'ULTRA_THIN', caption: 'subtle 角色 · 强透明' })
  }

  @Builder
  tabContent() {
    Md3Text({ content: '当前标签页内容（用 @BuilderParam 注入）', textScale: Md3TextScale.BodyMedium, tone: Md3TextTone.OnSurfaceVariant })
  }

  @Builder
  sheetContent() {
    Md3Text({ content: '底部弹层内容：这里通常放操作列表或设置项。', textScale: Md3TextScale.BodyMedium, tone: Md3TextTone.OnSurfaceVariant })
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      Column() {
        Md3TopBar({
          title: 'ArkUI Kit · MD3',
          showBack: false,
          elevated: true,
          actions: this.topActions
        })

        Scroll() {
          Column({ space: AppTheme.spacing.lg }) {
            // ===== ATOMS =====
            Md3Text({ content: 'ATOMS', textScale: Md3TextScale.HeadlineSmall, tone: Md3TextTone.OnSurface })
            Md3Text({ content: 'HeadlineSmall 24/32', textScale: Md3TextScale.HeadlineSmall, tone: Md3TextTone.OnSurface })
            Md3Text({ content: 'TitleLarge 22/28', textScale: Md3TextScale.TitleLarge, tone: Md3TextTone.OnSurface })
            Md3Text({ content: 'TitleMedium 16/24', textScale: Md3TextScale.TitleMedium, tone: Md3TextTone.OnSurface })
            Md3Text({ content: 'BodyMedium 14/20', textScale: Md3TextScale.BodyMedium, tone: Md3TextTone.OnSurfaceVariant })
            Md3Text({ content: 'LabelSmall 11/16', textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.Primary })

            Row({ space: AppTheme.spacing.sm }) {
              Md3Button({ label: 'Filled', variant: Md3ButtonVariant.Filled })
              Md3Button({ label: 'Tonal', variant: Md3ButtonVariant.Tonal })
            }
            .width('100%')
            Row({ space: AppTheme.spacing.sm }) {
              Md3Button({ label: 'Outlined', variant: Md3ButtonVariant.Outlined })
              Md3Button({ label: 'Text', variant: Md3ButtonVariant.Text })
            }
            .width('100%')
            Md3Button({ label: 'Loading', variant: Md3ButtonVariant.Filled, loading: true, fullWidth: true })
            Md3Button({ label: 'Disabled', variant: Md3ButtonVariant.Filled, isEnabled: false, fullWidth: true })

            Row({ space: AppTheme.spacing.lg }) {
              Md3Icon({ symbol: $r('sys.symbol.open_sidebar'), iconSize: AppTheme.spacing.xl })
              Md3Icon({ glyph: '★', iconSize: AppTheme.spacing.xl, tone: Md3TextTone.Primary })
              Md3Badge({ dot: true })
              Md3Badge({ count: 3 })
              Md3Badge({ count: 120, maxCount: 99 })
              Md3Spinner({ spinnerSize: Md3SpinnerSize.Small })
              Md3Spinner({ spinnerSize: Md3SpinnerSize.Large })
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)

            Md3Divider()
            Row({ space: AppTheme.spacing.md }) {
              Md3SkeletonBar({ widthValue: '40%' })
              Md3SkeletonBar({ widthValue: '30%' })
            }
            .width('100%')

            // ===== MOLECULES =====
            Md3Text({ content: 'MOLECULES', textScale: Md3TextScale.HeadlineSmall, tone: Md3TextTone.OnSurface })
            Column() {
              Md3ListItem({
                title: this.items[0],
                subtitle: this.subtitles[0],
                trailing: '1 项',
                selected: this.selectedItem === 0,
                onItemTap: () => {
                  this.selectedItem = 0;
                }
              })
              Md3ListItem({
                title: this.items[1],
                subtitle: this.subtitles[1],
                trailing: '1 项',
                selected: this.selectedItem === 1,
                onItemTap: () => {
                  this.selectedItem = 1;
                }
              })
            }
            .width('100%')
            .backgroundColor(this.colors().surfaceContainer)
            .borderRadius(AppTheme.radius.lg)
            .clip(true)

            Md3SearchField({
              placeholder: '搜索记录',
              value: this.query,
              onChange: (next: string) => {
                this.query = next;
              },
              onSubmit: () => {},
              onClear: () => {
                this.query = '';
              }
            })

            Md3CardHeader({
              title: '本周回顾',
              subtitle: '12 条语音 · 4 条合并',
              badgeCount: 4,
              actionLabel: '全部',
              onAction: () => {}
            })

            Md3FormField({
              label: '标题',
              value: this.formValue,
              placeholder: '给这条记录起个名字',
              helper: '最多 30 个字',
              error: this.formValue.length > 30 ? '标题过长' : '',
              onChange: (next: string) => {
                this.formValue = next;
              }
            })

            Md3SegmentedControl({
              items: this.segments,
              selectedIndex: this.segment,
              onSelect: (index: number) => {
                this.segment = index;
              }
            })

            Md3EmptyState({
              title: '还没有记录',
              description: '长按主界面的麦克风开始第一条语音记录。',
              actionLabel: '开始录制',
              compact: true,
              onAction: () => {
                this.selectedItem = 0;
              }
            })

            // ===== ORGANISMS =====
            Md3Text({ content: 'ORGANISMS', textScale: Md3TextScale.HeadlineSmall, tone: Md3TextTone.OnSurface })
            Md3TopBar({
              title: '返回式顶栏',
              showBack: true,
              elevated: false,
              onBack: () => {}
            })

            Md3Card({
              variant: Md3CardVariant.Elevated,
              content: this.cardBody
            })

            Md3SectionList({
              sections: this.sections,
              selected: this.items[this.selectedItem],
              onItemTap: (title: string, sectionTitle: string) => {
                this.selectedItem = title.indexOf('离线') >= 0 ? 1 : 0;
              }
            })

            Md3Tabs({
              tabs: this.tabs,
              activeIndex: this.tabSelected,
              onTabChange: (index: number) => {
                this.tabSelected = index;
              },
              content: this.tabContent
            })

            Row({ space: AppTheme.spacing.md }) {
              Md3Button({
                label: '打开底部弹层',
                variant: Md3ButtonVariant.Tonal,
                onTap: () => {
                  this.sheetOpen = true;
                }
              })
              Md3Button({
                label: '打开对话框',
                variant: Md3ButtonVariant.Outlined,
                onTap: () => {
                  this.dialogOpen = true;
                }
              })
            }
            .width('100%')

            Md3Text({ content: 'MATERIAL · supported=' + String(AppMaterial.supported()) + '  level=' + String(AppMaterial.level()),
              textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.OnSurfaceVariant })
            Md3Text({ content: '材质要叠在彩色底板上才能看出模糊/透明差异：下面这张渐变卡是三张材质卡的共同背景。',
              textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.OnSurfaceVariant })
            Column({ space: AppTheme.spacing.md }) {
              Md3Card({ variant: Md3CardVariant.Filled, material: MaterialRole.Regular, content: this.matRegular })
              Md3Card({ variant: Md3CardVariant.Filled, material: MaterialRole.Thick, content: this.matThick })
              Md3Card({ variant: Md3CardVariant.Filled, material: MaterialRole.UltraThin, content: this.matUltraThin })
            }
            .width('100%')
            .padding(AppTheme.spacing.lg)
            .borderRadius(AppTheme.radius.xl)
            .linearGradient({
              angle: 135,
              colors: [
                [this.colors().secondaryContainer, 0.0],
                [this.colors().tertiaryContainer, 0.55],
                [this.colors().primaryContainer, 1.0]
              ]
            })

            // ===== HARMONY（系统能力示例，不属于三层）=====
            Md3Text({ content: 'HARMONY', textScale: Md3TextScale.HeadlineSmall, tone: Md3TextTone.OnSurface })
            HarmonyShowcase()
          }
          .width('100%')
          .padding(AppTheme.spacing.lg)
          .alignItems(HorizontalAlign.Start)
        }
        .layoutWeight(1)
        .width('100%')
        .backgroundColor(this.colors().surface)
      }
      .width('100%')
      .height('100%')
      .backgroundColor(this.colors().surface)

      Md3BottomSheet({
        visible: this.sheetOpen,
        title: '操作',
        content: this.sheetContent,
        onClose: () => {
          this.sheetOpen = false;
        }
      })
      Md3Dialog({
        visible: this.dialogOpen,
        title: '删除这条记录？',
        message: '删除后无法恢复。',
        confirmLabel: '删除',
        cancelLabel: '取消',
        onConfirm: () => {
          this.dialogOpen = false;
        },
        onCancel: () => {
          this.dialogOpen = false;
        }
      })
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.colors().surface)
  }
}
