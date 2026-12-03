/**
 * Md3Badge —— 徽标原子：圆点（未读数提示）或数字计数。
 *
 * 四态：hidden（0 且非 dot）/ dot / count / overflow（> maxCount 显示 “99+”）。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';
import { Md3Text, Md3TextScale, Md3TextTone } from './Text';

export enum Md3BadgeTone {
  Error = 0,
  Primary = 1
}

@Component
export struct Md3Badge {
  @Prop count: number = 0;
  @Prop maxCount: number = 99;
  @Prop dot: boolean = false;
  @Prop tone: Md3BadgeTone = Md3BadgeTone.Error;

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  private bg(): string {
    return this.tone === Md3BadgeTone.Primary ? this.colors().primary : this.colors().error;
  }

  private text(): string {
    return this.count > this.maxCount ? String(this.maxCount) + '+' : String(this.count);
  }

  build() {
    if (this.dot) {
      Circle()
        .width(AppTheme.spacing.sm)
        .height(AppTheme.spacing.sm)
        .fill(this.bg())
    } else if (this.count > 0) {
      Row() {
        Md3Text({ content: this.text(), textScale: Md3TextScale.LabelSmall, tone: Md3TextTone.OnPrimary })
      }
      .constraintSize({ minWidth: AppTheme.spacing.lg })
      .padding({ left: AppTheme.spacing.xs, right: AppTheme.spacing.xs, top: 0, bottom: 0 })
      .height(AppTheme.spacing.lg)
      .justifyContent(FlexAlign.Center)
      .borderRadius(AppTheme.radius.full)
      .backgroundColor(this.bg())
    }
  }
}
