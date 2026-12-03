/**
 * Md3SegmentedControl —— 单选分段分子：一排可点 chip，单选用 secondaryContainer。
 *
 * 四态：normal / selected / unselected / disabled。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';
import { Md3Text, Md3TextScale, Md3TextTone } from '../atoms/Text';

@Component
export struct Md3SegmentedControl {
  @Prop items: string[] = [];
  @Prop selectedIndex: number = 0;
  @Prop isEnabled: boolean = true;

  onSelect: (index: number) => void = () => {};

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  build() {
    Row({ space: AppTheme.spacing.xs }) {
      ForEach(this.items, (item: string, index: number) => {
        Row() {
          Md3Text({
            content: item,
            textScale: Md3TextScale.LabelSmall,
            tone: index === this.selectedIndex ? Md3TextTone.OnSecondaryContainer : Md3TextTone.OnSurfaceVariant
          })
        }
        .padding({
          left: AppTheme.spacing.md,
          right: AppTheme.spacing.md,
          top: AppTheme.spacing.xs,
          bottom: AppTheme.spacing.xs
        })
        .backgroundColor(index === this.selectedIndex ? this.colors().secondaryContainer : this.colors().transparent)
        .borderRadius(AppTheme.radius.full)
        .onClick(() => {
          if (this.isEnabled) {
            this.onSelect(index);
          }
        })
      }, (item: string) => item)
    }
    .width('100%')
    .padding(AppTheme.spacing.xs)
    .backgroundColor(this.colors().surfaceContainer)
    .borderRadius(AppTheme.radius.full)
    .opacity(this.isEnabled ? 1 : 0.6)
  }
}
