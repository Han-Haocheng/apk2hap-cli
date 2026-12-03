/**
 * Md3Tabs —— 标签页有机体：Tab 栏 + 内容切换（内容用 @BuilderParam 注入）。
 *
 * 四态：normal / active / inactive / disabled（由调用方决定是否响应）。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';
import { Md3Text, Md3TextScale, Md3TextTone } from '../atoms/Text';

@Component
export struct Md3Tabs {
  @Prop tabs: string[] = [];
  @Prop activeIndex: number = 0;
  onTabChange: (index: number) => void = () => {};
  @BuilderParam content: () => void = this.emptyContent;

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  @Builder
  emptyContent() {
  }

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  build() {
    Column({ space: AppTheme.spacing.md }) {
      Row({ space: AppTheme.spacing.xs }) {
        ForEach(this.tabs, (label: string, index: number) => {
          Column({ space: AppTheme.spacing.xs }) {
            Md3Text({
              content: label,
              textScale: Md3TextScale.LabelSmall,
              tone: index === this.activeIndex ? Md3TextTone.Primary : Md3TextTone.OnSurfaceVariant
            })
            Row()
              .width('100%')
              .height(AppTheme.spacing.xs / 2)
              .backgroundColor(index === this.activeIndex ? this.colors().primary : this.colors().transparent)
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Center)
          .onClick(() => {
            this.onTabChange(index);
          })
        }, (label: string) => label)
      }
      .width('100%')
      this.content()
    }
    .width('100%')
  }
}
