/**
 * KitDemo —— ArkUI Kit 第一版的视觉对照页（快照基准）。
 *
 * 用法：把本文件放进 entry/src/main/ets/pages/（或改 @Entry 所在页面 import 它），
 * 让六个组件同屏出现：Button 四变体 + 两态、Card 三变体、ListItem、TopBar、EmptyState、Loading。
 * 本页只做布局演示，不含业务：所有颜色/圆角/字号都经 AppTheme 取值。
 */
import { AppTheme, Md3ThemeMode } from '../theme/AppTheme';
import { Md3Button, Md3ButtonVariant } from '../components/Button';
import { Md3Card, Md3CardVariant } from '../components/Card';
import { Md3ListItem } from '../components/ListItem';
import { Md3TopBar } from '../components/TopBar';
import { Md3EmptyState } from '../components/EmptyState';
import { Md3Loading, Md3LoadingMode } from '../components/Loading';

@Entry
@Component
struct KitDemo {
  @StorageProp('md3.revision') kitThemeRevision: number = 0;
  @State selectedItem: number = 0;
  private items: string[] = ['语音记录 · 12:40', '离线缓存已更新', '发现 3 个待合并条目'];
  private subtitles: string[] = ['已转写 1 分 12 秒', '共 24 MB，可离线使用', '点按合并为一个条目'];

  @Builder
  sectionTitle(text: string) {
    Text(text)
      .fontSize(AppTheme.typography.labelSmall.size)
      .lineHeight(AppTheme.typography.labelSmall.lineHeight)
      .fontWeight(AppTheme.typography.labelSmall.weight)
      .fontColor(AppTheme.color.onSurfaceVariant)
  }

  @Builder
  topActions() {
    Md3Button({
      label: AppTheme.isDark ? 'Light' : 'Dark',
      variant: Md3ButtonVariant.Text,
      onTap: () => {
        // 真机踩坑：@Builder 内 this 绑定不可靠（曾因 this.toggleTheme undefined 抛 TypeError 崩溃），
        // 这里只调模块级静态方法，不碰 this 成员。
        AppTheme.setMode(AppTheme.isDark ? Md3ThemeMode.Light : Md3ThemeMode.Dark);
      }
    })
  }

  @Builder
  cardBody() {
    Column({ space: AppTheme.spacing.sm }) {
      Text('本周回顾')
        .fontSize(AppTheme.typography.titleMedium.size)
        .lineHeight(AppTheme.typography.titleMedium.lineHeight)
        .fontWeight(AppTheme.typography.titleMedium.weight)
        .fontColor(AppTheme.color.onSurface)
      Text('你记录了 12 条语音，自动合并 4 条。')
        .fontSize(AppTheme.typography.bodyMedium.size)
        .lineHeight(AppTheme.typography.bodyMedium.lineHeight)
        .fontColor(AppTheme.color.onSurfaceVariant)
      Md3Button({
        label: '查看明细',
        variant: Md3ButtonVariant.Tonal,
        onTap: () => {
          // 同样不写 this：@Builder 内用 AppStorage 模块级 API 表达「点过」
          const opened: boolean = AppStorage.get<boolean>('demo.detailOpen') ?? false;
          AppStorage.setOrCreate<boolean>('demo.detailOpen', !opened);
        }
      })
    }
    .alignItems(HorizontalAlign.Start)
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
          this.sectionTitle('BUTTON')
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

          this.sectionTitle('CARD')
          Md3Card({
            variant: Md3CardVariant.Elevated,
            content: this.cardBody
          })
          Md3Card({ variant: Md3CardVariant.Filled, content: this.cardBody, selected: false })
          Md3Card({ variant: Md3CardVariant.Outlined, content: this.cardBody, selected: true })

          this.sectionTitle('LIST')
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
          .backgroundColor(AppTheme.color.surfaceContainer)
          .borderRadius(AppTheme.radius.lg)

          this.sectionTitle('EMPTY STATE')
          Md3EmptyState({
            title: '还没有记录',
            description: '长按主界面的麦克风开始第一条语音记录。',
            actionLabel: '开始录制',
            compact: true,
            onAction: () => {
              this.selectedItem = 0;
            }
          })

          this.sectionTitle('LOADING')
          Md3Loading({ mode: Md3LoadingMode.Spinner, label: '正在同步…' })
          Md3Loading({ mode: Md3LoadingMode.Skeleton })
        }
        .width('100%')
        .padding(AppTheme.spacing.lg)
        .alignItems(HorizontalAlign.Start)
      }
      .layoutWeight(1)
      .width('100%')
      .backgroundColor(AppTheme.color.surface)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(AppTheme.color.surface)
  }
}
