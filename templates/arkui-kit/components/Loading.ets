/**
 * Md3Loading —— MD3 加载态：spinner / skeleton / inline 三种形态。
 *
 * 四态：spinner（转圈）/ skeleton（骨架屏）/ inline（内联小转圈）/ disabled（静态占位）。
 * 动效：时长取 motion.medium 的整数倍，曲线取 motion.curves；reduceMotion 时不启动动画。
 * 约定：颜色、圆角、间距全部取自 AppTheme。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';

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

  /** 读版本号建立 UI 依赖；build 之外的 @Builder 里不能用 this.colors()（this 绑定不可靠）。 */
  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }
  @State angle: number = 0;
  @State shimmer: number = 0.45;

  private skeletonRows: number[] = [0, 1, 2, 3];
  /** 骨架行宽：用字段数组而不是成员方法（@Builder 里 this.method() 在真机会丢 this）。 */
  private skeletonWidths: string[] = ['72%', '94%', '86%', '58%'];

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

  @Builder
  spinnerBox(primary: string, track: string) {
    Stack() {
      Circle()
        .width(AppTheme.spacing.xxl)
        .height(AppTheme.spacing.xxl)
        .fill(AppTheme.color.transparent)
        .stroke(track)
        .strokeWidth(3)
      Circle()
        .width(AppTheme.spacing.xxl)
        .height(AppTheme.spacing.xxl)
        .fill(AppTheme.color.transparent)
        .stroke(primary)
        .strokeWidth(3)
        .strokeDashArray([AppTheme.spacing.lg, AppTheme.spacing.xxl])
    }
    .rotate({ angle: this.angle })
  }

  @Builder
  skeletonBox(surface: string, shimmer: number) {
    Column({ space: AppTheme.spacing.sm }) {
      ForEach(this.skeletonRows, (index: number) => {
        Row() {
          Rect()
            .width(this.skeletonWidths[index])
            .height(AppTheme.spacing.md)
            .radius(AppTheme.radius.sm)
            .fill(surface)
            .opacity(shimmer)
        }
        .width('100%')
      }, (index: number) => 'skeleton-' + index)
    }
    .width('100%')
  }

  build() {
    Column({ space: AppTheme.spacing.md }) {
      if (this.mode === Md3LoadingMode.Skeleton) {
        this.skeletonBox(this.colors().surfaceVariant, this.shimmer)
      } else if (this.mode === Md3LoadingMode.Inline) {
        LoadingProgress()
          .width(AppTheme.spacing.lg)
          .height(AppTheme.spacing.lg)
          .color(this.isEnabled ? this.colors().primary : this.colors().onSurfaceVariant)
      } else {
        this.spinnerBox(this.colors().primary, this.colors().outlineVariant)
      }
      if (this.label !== '') {
        Text(this.label)
          .fontSize(AppTheme.typography.labelSmall.size)
          .lineHeight(AppTheme.typography.labelSmall.lineHeight)
          .fontColor(this.colors().onSurfaceVariant)
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Center)
    .justifyContent(FlexAlign.Center)
    .opacity(this.isEnabled ? 1 : 0.5)
  }
}
