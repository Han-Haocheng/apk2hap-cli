/**
 * Md3TopBar —— MD3 顶栏：返回 + 标题 + 动作位（@BuilderParam）。
 *
 * 四态：normal / elevated（滚动后抬升，加 level2 阴影）/ disabled（返回禁用）/ busy（动作位骨架）。
 * 约定：高度、字号、颜色、阴影全部取自 AppTheme。
 */
import { AppTheme } from '../theme/AppTheme';

@Component
export struct Md3TopBar {
  @Prop title: string = '';
  @Prop showBack: boolean = true;
  @Prop backEnabled: boolean = true;
  @Prop elevated: boolean = false;
  @Prop busy: boolean = false;

  onBack: () => void = () => {};
  @BuilderParam actions: () => void = this.emptyActions;

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  @Builder
  emptyActions() {
  }

  build() {
    Column() {
      Row({ space: AppTheme.spacing.md }) {
        if (this.showBack) {
          Text('←')
            .fontSize(AppTheme.typography.titleLarge.size)
            .lineHeight(AppTheme.typography.titleLarge.lineHeight)
            .fontColor(this.backEnabled ? AppTheme.color.onSurface : AppTheme.color.onSurfaceVariant)
            .opacity(this.backEnabled ? 1 : 0.5)
            .padding({
              left: AppTheme.spacing.md,
              right: AppTheme.spacing.md,
              top: AppTheme.spacing.sm,
              bottom: AppTheme.spacing.sm
            })
            .onClick(() => {
              if (this.backEnabled && !this.busy) {
                this.onBack();
              }
            })
        }
        Text(this.title)
          .fontSize(AppTheme.typography.titleLarge.size)
          .lineHeight(AppTheme.typography.titleLarge.lineHeight)
          .fontWeight(AppTheme.typography.titleMedium.weight)
          .fontColor(AppTheme.color.onSurface)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (this.busy) {
          LoadingProgress()
            .width(AppTheme.spacing.lg)
            .height(AppTheme.spacing.lg)
            .color(AppTheme.color.primary)
        } else {
          this.actions()
        }
      }
      .width('100%')
      .height(AppTheme.spacing.xxl + AppTheme.spacing.xl)
      .alignItems(VerticalAlign.Center)
      .padding({ left: AppTheme.spacing.xs, right: AppTheme.spacing.lg })
      .backgroundColor(AppTheme.color.surface)
      .shadow(this.elevated
        ? {
          radius: AppTheme.elevation.level2.radius,
          color: AppTheme.elevation.level2.color,
          offsetY: AppTheme.elevation.level2.offsetY
        }
        : {
          radius: AppTheme.elevation.level1.radius,
          color: AppTheme.color.transparent,
          offsetY: AppTheme.elevation.level1.offsetY
        })
    }
    .width('100%')
  }
}
