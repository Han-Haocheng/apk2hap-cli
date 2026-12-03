/**
 * KitDemo —— ArkUI Kit 第一版的视觉对照页（快照基准）。
 *
 * 用法：把本文件放进 entry/src/main/ets/pages/（或改 @Entry 所在页面 import 它），
 * 让六个组件同屏出现：Button 四变体 + 两态、Card 三变体、ListItem、TopBar、EmptyState、Material、Loading。
 * 本页只做布局演示，不含业务：所有颜色/圆角/字号都经 AppTheme 取值。
 *
 * 两个真机踩坑（已修复，勿回退）：
 *   1. @Builder 里不要调 this.xxx() —— this 绑定不可靠，点击即 TypeError；
 *   2. 主题切换要能刷新：颜色必须经 this.colors() 读取 @StorageProp 版本号建立依赖，
 *      静态 AppTheme.color 不足以触发重建；@Builder 里不能 this.colors()，所以把颜色/文案当参数传入，
 *      或只用「自己带 @StorageProp 的子组件」渲染。
 */
import { AppTheme, Md3ColorScheme, Md3ThemeMode } from '../theme/AppTheme';
import { AppMaterial, MaterialRole } from '../theme/AppMaterial';
import { Md3Button, Md3ButtonVariant } from '../components/Button';
import { Md3Card, Md3CardVariant } from '../components/Card';
import { Md3ListItem } from '../components/ListItem';
import { Md3TopBar } from '../components/TopBar';
import { Md3EmptyState } from '../components/EmptyState';
import { Md3Loading, Md3LoadingMode } from '../components/Loading';

/** 顶栏右侧的主题切换按钮：自带 @StorageProp，切主题后自己刷新文案。 */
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

/** 卡片正文：自带 @StorageProp，避免 @Builder 里取色的旧色残留。 */
@Component
struct KitCardBody {
  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  build() {
    Column({ space: AppTheme.spacing.sm }) {
      Text('本周回顾')
        .fontSize(AppTheme.typography.titleMedium.size)
        .lineHeight(AppTheme.typography.titleMedium.lineHeight)
        .fontWeight(AppTheme.typography.titleMedium.weight)
        .fontColor(this.colors().onSurface)
      Text('你记录了 12 条语音，自动合并 4 条。')
        .fontSize(AppTheme.typography.bodyMedium.size)
        .lineHeight(AppTheme.typography.bodyMedium.lineHeight)
        .fontColor(this.colors().onSurfaceVariant)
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

/** 材质对照卡片正文：标题 + 说明，颜色随主题刷新。 */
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
      Text(this.heading)
        .fontSize(AppTheme.typography.titleMedium.size)
        .lineHeight(AppTheme.typography.titleMedium.lineHeight)
        .fontWeight(AppTheme.typography.titleMedium.weight)
        .fontColor(this.colors().onSurface)
      Text(this.caption)
        .fontSize(AppTheme.typography.labelSmall.size)
        .lineHeight(AppTheme.typography.labelSmall.lineHeight)
        .fontColor(this.colors().onSurfaceVariant)
    }
    .alignItems(HorizontalAlign.Start)
  }
}

@Entry
@Component
struct KitDemo {
  @StorageProp('md3.revision') kitThemeRevision: number = 0;
  @State selectedItem: number = 0;
  private items: string[] = ['语音记录 · 12:40', '离线缓存已更新', '发现 3 个待合并条目'];
  private subtitles: string[] = ['已转写 1 分 12 秒', '共 24 MB，可离线使用', '点按合并为一个条目'];

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  @Builder
  sectionTitle(text: string, color: string) {
    Text(text)
      .fontSize(AppTheme.typography.labelSmall.size)
      .lineHeight(AppTheme.typography.labelSmall.lineHeight)
      .fontWeight(AppTheme.typography.labelSmall.weight)
      .fontColor(color)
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

  build() {
    Column() {
      Md3TopBar({
        title: 'ArkUI Kit · MD3',
        showBack: false,
        elevated: true,
        actions: this.topActions
      })

      Scroll() {
        Column({ space: AppTheme.spacing.lg }) {
          this.sectionTitle('BUTTON', this.colors().onSurfaceVariant)
          Row({ space: AppTheme.spacing.sm }) {
            Md3Button({ label: 'Filled', variant: Md3ButtonVariant.Filled })
          }
          .width('100%')
          Row({ space: AppTheme.spacing.sm }) {
            Md3Button({ label: 'Tonal', variant: Md3ButtonVariant.Tonal })
            Md3Button({ label: 'Outlined', variant: Md3ButtonVariant.Outlined })
            Md3Button({ label: 'Text', variant: Md3ButtonVariant.Text })
          }
          .width('100%')
          Md3Button({ label: 'Loading', variant: Md3ButtonVariant.Filled, loading: true, fullWidth: true })
          Md3Button({ label: 'Disabled', variant: Md3ButtonVariant.Filled, isEnabled: false, fullWidth: true })

          this.sectionTitle('CARD', this.colors().onSurfaceVariant)
          Md3Card({
            variant: Md3CardVariant.Elevated,
            content: this.cardBody
          })
          Md3Card({ variant: Md3CardVariant.Filled, content: this.cardBody, selected: false })
          Md3Card({ variant: Md3CardVariant.Outlined, content: this.cardBody, selected: true })

          this.sectionTitle('LIST', this.colors().onSurfaceVariant)
          Column() {
            ForEach(this.items, (title: string, index: number) => {
              Md3ListItem({
                title: title,
                subtitle: this.subtitles[index],
                trailing: '1 项',
                selected: this.selectedItem === index,
                onItemTap: () => {
                  this.selectedItem = index;
                }
              })
            }, (title: string) => title)
          }
          .width('100%')
          .backgroundColor(this.colors().surfaceContainer)
          .borderRadius(AppTheme.radius.lg)

          this.sectionTitle('EMPTY STATE', this.colors().onSurfaceVariant)
          Md3EmptyState({
            title: '还没有记录',
            description: '长按主界面的麦克风开始第一条语音记录。',
            actionLabel: '开始录制',
            compact: true,
            onAction: () => {
              this.selectedItem = 0;
            }
          })

          this.sectionTitle('MATERIAL', this.colors().onSurfaceVariant)
          Text('supported=' + String(AppMaterial.supported()) + '  level=' + String(AppMaterial.level()))
            .fontSize(AppTheme.typography.labelSmall.size)
            .lineHeight(AppTheme.typography.labelSmall.lineHeight)
            .fontColor(this.colors().onSurfaceVariant)
          Column({ space: AppTheme.spacing.md }) {
            Md3Card({ variant: Md3CardVariant.Filled, material: MaterialRole.Regular, content: this.matRegular })
            Md3Card({ variant: Md3CardVariant.Filled, material: MaterialRole.Thick, content: this.matThick })
            Md3Card({ variant: Md3CardVariant.Filled, material: MaterialRole.UltraThin, content: this.matUltraThin })
          }
          .width('100%')

          this.sectionTitle('LOADING', this.colors().onSurfaceVariant)
          Md3Loading({ mode: Md3LoadingMode.Spinner, label: '正在同步…' })
          Md3Loading({ mode: Md3LoadingMode.Skeleton })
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
  }
}
