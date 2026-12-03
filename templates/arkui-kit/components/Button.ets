/**
 * Md3Button —— MD3 按钮（filled / tonal / outlined / text）。
 *
 * 四态：normal / pressed（按压缩放，时长取 motion.instant）/ disabled / loading。
 * 约定：颜色、圆角、字号、间距、动效全部取自 AppTheme，本文件不写字面量颜色/圆角/字号。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';

/** 视觉变体。数值枚举是为了让清单/快照稳定，不要改成字符串。 */
export enum Md3ButtonVariant {
  Filled = 0,
  Tonal = 1,
  Outlined = 2,
  Text = 3
}

@Component
export struct Md3Button {
  @Prop label: string = '';
  @Prop variant: Md3ButtonVariant = Md3ButtonVariant.Filled;
  @Prop isEnabled: boolean = true;
  @Prop loading: boolean = false;
  @Prop fullWidth: boolean = false;
  /** 事件一律走回调，不在组件里做业务。 */
  onTap: () => void = () => {};

  /** 订阅主题版本号：切主题后重建并重取颜色（只读，勿写）。 */
  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  /** 读版本号建立 UI 依赖：ArkUI 只重建读过状态变量的元素，光靠静态 getter 切主题不会刷新。 */
  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }
  @State pressed: boolean = false;

  private container(): string {
    if (this.variant === Md3ButtonVariant.Filled) {
      return AppTheme.color.primary;
    }
    if (this.variant === Md3ButtonVariant.Tonal) {
      return AppTheme.color.secondaryContainer;
    }
    return AppTheme.color.transparent;
  }

  private foreground(): string {
    if (this.variant === Md3ButtonVariant.Filled && this.isEnabled) {
      return AppTheme.color.onPrimary;
    }
    if (this.variant === Md3ButtonVariant.Tonal && this.isEnabled) {
      return AppTheme.color.onSecondaryContainer;
    }
    if (this.variant === Md3ButtonVariant.Text && !this.isEnabled) {
      return AppTheme.color.onSurfaceVariant;
    }
    return this.isEnabled ? AppTheme.color.primary : AppTheme.color.onSurfaceVariant;
  }

  private showBorder(): boolean {
    return this.variant === Md3ButtonVariant.Outlined;
  }

  private interactive(): boolean {
    return this.isEnabled && !this.loading;
  }

  private pressIn(): void {
    this.getUIContext().animateTo({
      duration: AppTheme.motionDuration(AppTheme.motion.instant),
      curve: AppTheme.motion.curves.standard
    }, () => {
      this.pressed = true;
    });
  }

  private pressOut(): void {
    this.getUIContext().animateTo({
      duration: AppTheme.motionDuration(AppTheme.motion.instant),
      curve: AppTheme.motion.curves.decelerate
    }, () => {
      this.pressed = false;
    });
  }

  build() {
    Row({ space: AppTheme.spacing.sm }) {
      if (this.loading) {
        LoadingProgress()
          .width(AppTheme.spacing.lg)
          .height(AppTheme.spacing.lg)
          .color(this.foreground())
      }
      Text(this.label)
        .fontSize(AppTheme.typography.labelSmall.size)
        .lineHeight(AppTheme.typography.labelSmall.lineHeight)
        .fontWeight(AppTheme.typography.labelSmall.weight)
        .fontColor(this.foreground())
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .justifyContent(FlexAlign.Center)
    .padding({
      left: AppTheme.spacing.xl,
      right: AppTheme.spacing.xl,
      top: AppTheme.spacing.md,
      bottom: AppTheme.spacing.md
    })
    .height(AppTheme.spacing.xxl + AppTheme.spacing.lg)
    .constraintSize({ minWidth: this.fullWidth ? '100%' : 0 })
    .borderRadius(AppTheme.radius.full)
    .backgroundColor(this.container())
    .border(this.showBorder()
      ? { width: 1, color: this.colors().outline }
      : { width: 0, color: this.colors().transparent })
    .opacity(this.isEnabled ? (this.pressed ? 0.88 : 1) : 0.5)
    .scale(this.pressed && this.interactive() ? { x: 0.98, y: 0.98 } : { x: 1, y: 1 })
    .onTouch((event: TouchEvent) => {
      if (!this.interactive()) {
        return;
      }
      if (event.type === TouchType.Down) {
        this.pressIn();
      } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
        this.pressOut();
      }
    })
    .onClick(() => {
      if (this.interactive()) {
        this.onTap();
      }
    })
  }
}
