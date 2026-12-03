/**
 * Md3Divider —— 分割线原子：水平/垂直，两端可留 token 间距内缩。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';

@Component
export struct Md3Divider {
  @Prop vertical: boolean = false;
  @Prop insetStart: number = 0;
  @Prop insetEnd: number = 0;

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  build() {
    Divider()
      .vertical(this.vertical)
      .strokeWidth(1)
      .color(this.colors().outlineVariant)
      .margin(this.vertical
        ? { top: this.insetStart, bottom: this.insetEnd }
        : { left: this.insetStart, right: this.insetEnd })
  }
}
