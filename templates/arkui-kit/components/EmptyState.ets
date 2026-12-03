/**
 * Md3EmptyState —— MD3 空状态：图形 + 标题 + 说明 + 可选动作。
 *
 * 四态：normal / compact（紧凑内边距）/ withAction（有动作按钮）/ disabled。
 * 约定：颜色、字号、间距、圆角全部取自 AppTheme。
 */
import { AppTheme } from '../theme/AppTheme';
import { Md3Button, Md3ButtonVariant } from './Button';

@Component
export struct Md3EmptyState {
  @Prop title: string = '';
  @Prop description: string = '';
  @Prop iconText: string = '◌';
  @Prop actionLabel: string = '';
  @Prop compact: boolean = false;
  @Prop isEnabled: boolean = true;

  onAction: () => void = () => {};

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  build() {
    Column({ space: AppTheme.spacing.md }) {
      Text(this.iconText)
        .fontSize(AppTheme.typography.headlineSmall.size)
        .lineHeight(AppTheme.typography.headlineSmall.lineHeight)
        .fontColor(AppTheme.color.onSurfaceVariant)
        .width(AppTheme.spacing.xxl * 2)
        .height(AppTheme.spacing.xxl * 2)
        .textAlign(TextAlign.Center)
        .borderRadius(AppTheme.radius.full)
        .backgroundColor(AppTheme.color.surfaceVariant)
      Text(this.title)
        .fontSize(AppTheme.typography.titleMedium.size)
        .lineHeight(AppTheme.typography.titleMedium.lineHeight)
        .fontWeight(AppTheme.typography.titleMedium.weight)
        .fontColor(AppTheme.color.onSurface)
        .textAlign(TextAlign.Center)
      if (this.description !== '') {
        Text(this.description)
          .fontSize(AppTheme.typography.bodyMedium.size)
          .lineHeight(AppTheme.typography.bodyMedium.lineHeight)
          .fontColor(AppTheme.color.onSurfaceVariant)
          .textAlign(TextAlign.Center)
      }
      if (this.actionLabel !== '') {
        Md3Button({
          label: this.actionLabel,
          variant: Md3ButtonVariant.Tonal,
          isEnabled: this.isEnabled,
          onTap: () => {
            this.onAction();
          }
        })
      }
    }
    .width('100%')
    .padding({
      left: AppTheme.spacing.xl,
      right: AppTheme.spacing.xl,
      top: this.compact ? AppTheme.spacing.lg : AppTheme.spacing.xxl,
      bottom: this.compact ? AppTheme.spacing.lg : AppTheme.spacing.xxl
    })
    .alignItems(HorizontalAlign.Center)
    .justifyContent(FlexAlign.Center)
    .opacity(this.isEnabled ? 1 : 0.6)
  }
}
