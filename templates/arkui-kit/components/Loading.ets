/**
 * Md3Loading —— MD3 加载态：spinner / skeleton / inline 三种形态。
 *
 * 四态：spinner（转圈）/ skeleton（骨架屏）/ inline（内联小转圈）/ disabled（静态占位）。
 * 动效：时长取 motion.medium 的整数倍，曲线取 motion.curves；reduceMotion 时不启动动画。
 * 约定：颜色、圆角、间距全部取自 AppTheme。
 */
import { AppTheme } from '../theme/AppTheme';

export enum Md3LoadingMode {
  Spinner = 0,
  Skeleton = 1,
  Inline = 2
}

@Component
export struct Md3Loading {
  @Prop mode: Md3LoadingMode = Md3LoadingMode.Spinner;
  @Prop label: string = '';
  @Prop isEnabled: boolean = true;

  @StorageProp('md3.revision') kitThemeRevision: number = 0;
  @State angle: number = 0;
  @State shimmer: number = 0.45;

  private skeletonRows: number[] = [0, 1, 2, 3];

  aboutToAppear(): void {
    if (!this.isEnabled || AppTheme.reduceMotion) {
      return;
    }
    this.startSpin();
    this.startShimmer();
  }

  private startSpin(): void {
    this.getUIContext().animateTo({
      duration: AppTheme.motionDuration(AppTheme.motion.medium * 3),
      curve: Curve.Linear,
      iterations: -1
    }, () => {
      this.angle = 360;
    });
  }

  private startShimmer(): void {
    this.getUIContext().animateTo({
      duration: AppTheme.motionDuration(AppTheme.motion.medium * 4),
      curve: AppTheme.motion.curves.standard,
      iterations: -1,
      playMode: PlayMode.Alternate
    }, () => {
      this.shimmer = 1;
    });
  }

  private rowWidth(index: number): string {
    if (index === 0) {
      return '72%';
    }
    if (index === 1) {
      return '94%';
    }
    if (index === 2) {
      return '86%';
    }
    return '58%';
  }

  @Builder
  spinnerBox() {
    Stack() {
      Circle()
        .width(AppTheme.spacing.xxl)
        .height(AppTheme.spacing.xxl)
        .fill(AppTheme.color.transparent)
        .stroke(AppTheme.color.outlineVariant)
        .strokeWidth(3)
      Circle()
        .width(AppTheme.spacing.xxl)
        .height(AppTheme.spacing.xxl)
        .fill(AppTheme.color.transparent)
        .stroke(AppTheme.color.primary)
        .strokeWidth(3)
        .strokeDashArray([AppTheme.spacing.lg, AppTheme.spacing.xxl])
    }
    .rotate({ angle: this.angle })
  }

  @Builder
  skeletonBox() {
    Column({ space: AppTheme.spacing.sm }) {
      ForEach(this.skeletonRows, (index: number) => {
        Row() {
          Rect()
            .width(this.rowWidth(index))
            .height(AppTheme.spacing.md)
            .radius(AppTheme.radius.sm)
            .fill(AppTheme.color.surfaceVariant)
            .opacity(this.shimmer)
        }
        .width('100%')
      }, (index: number) => 'skeleton-' + index)
    }
    .width('100%')
  }

  build() {
    Column({ space: AppTheme.spacing.md }) {
      if (this.mode === Md3LoadingMode.Skeleton) {
        this.skeletonBox()
      } else if (this.mode === Md3LoadingMode.Inline) {
        LoadingProgress()
          .width(AppTheme.spacing.lg)
          .height(AppTheme.spacing.lg)
          .color(this.isEnabled ? AppTheme.color.primary : AppTheme.color.onSurfaceVariant)
      } else {
        this.spinnerBox()
      }
      if (this.label !== '') {
        Text(this.label)
          .fontSize(AppTheme.typography.labelSmall.size)
          .lineHeight(AppTheme.typography.labelSmall.lineHeight)
          .fontColor(AppTheme.color.onSurfaceVariant)
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Center)
    .justifyContent(FlexAlign.Center)
    .opacity(this.isEnabled ? 1 : 0.5)
  }
}
