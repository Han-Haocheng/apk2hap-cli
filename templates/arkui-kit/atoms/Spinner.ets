/**
 * Md3Spinner —— 圆形加载原子：系统 LoadingProgress，颜色/尺寸走 token。
 *
 * 四态：normal / small / large（尺寸）；可用 tone 改色。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';
import { Md3TextTone } from './Text';

export enum Md3SpinnerSize {
  Small = 0,
  Large = 1
}

@Component
export struct Md3Spinner {
  @Prop spinnerSize: Md3SpinnerSize = Md3SpinnerSize.Small;
  @Prop tone: Md3TextTone = Md3TextTone.Primary;

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  private px(): number {
    return this.spinnerSize === Md3SpinnerSize.Large ? AppTheme.spacing.xxl : AppTheme.spacing.lg;
  }

  private colorOf(): string {
    return this.tone === Md3TextTone.OnSurfaceVariant ? this.colors().onSurfaceVariant : this.colors().primary;
  }

  build() {
    LoadingProgress()
      .width(this.px())
      .height(this.px())
      .color(this.colorOf())
  }
}
