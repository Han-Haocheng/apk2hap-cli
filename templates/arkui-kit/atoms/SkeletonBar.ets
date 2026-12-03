/**
 * Md3SkeletonBar —— 骨架条原子：一条 surfaceVariant 占位条。
 *
 * 用法：Md3SkeletonBar({ width: '72%' })；宽度可以传百分比或数值。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';

@Component
export struct Md3SkeletonBar {
  @Prop widthValue: string = '100%';
  /** 0 表示取 spacing.md。 */
  @Prop barHeight: number = 0;
  /** 0 表示取 radius.sm。 */
  @Prop barRadius: number = 0;

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  build() {
    Rect()
      .width(this.widthValue)
      .height(this.barHeight > 0 ? this.barHeight : AppTheme.spacing.md)
      .radius(this.barRadius > 0 ? this.barRadius : AppTheme.radius.sm)
      .fill(this.colors().surfaceVariant)
  }
}
