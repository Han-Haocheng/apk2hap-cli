/**
 * Md3Card —— MD3 卡片（filled / elevated / outlined），内容用 @BuilderParam 注入。
 *
 * 四态：normal / pressed（点击反馈，时长取 motion.short）/ disabled / selected。
 * 约定：颜色、圆角、阴影全部取自 AppTheme。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';
import { AppMaterial, MaterialRole } from '../theme/AppMaterial';

export enum Md3CardVariant {
  Filled = 0,
  Elevated = 1,
  Outlined = 2
}

@Component
export struct Md3Card {
  @Prop variant: Md3CardVariant = Md3CardVariant.Filled;
  @Prop isEnabled: boolean = true;
  @Prop selected: boolean = false;
  /** 系统材质角色：默认 surface→REGULAR；none 关闭材质。 */
  @Prop material: MaterialRole = MaterialRole.Regular;
  @BuilderParam content: () => void = this.emptyContent;

  onTap: () => void = () => {};

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  /** 读版本号建立 UI 依赖：ArkUI 只重建读过状态变量的元素，光靠静态 getter 切主题不会刷新。 */
  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }
  @State pressed: boolean = false;

  @Builder
  emptyContent() {
  }

  private container(): string {
    if (this.selected) {
      return AppTheme.color.secondaryContainer;
    }
    if (this.variant === Md3CardVariant.Outlined) {
      return AppTheme.color.transparent;
    }
    return AppTheme.color.surfaceContainer;
  }

  private materialOn(): boolean {
    return AppMaterial.resolve(this.material, true) !== undefined;
  }

  private pressIn(): void {
    this.getUIContext().animateTo({
      duration: AppTheme.motionDuration(AppTheme.motion.short),
      curve: AppTheme.motion.curves.standard
    }, () => {
      this.pressed = true;
    });
  }

  private pressOut(): void {
    this.getUIContext().animateTo({
      duration: AppTheme.motionDuration(AppTheme.motion.short),
      curve: AppTheme.motion.curves.decelerate
    }, () => {
      this.pressed = false;
    });
  }

  build() {
    Column() {
      this.content()
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(AppTheme.spacing.lg)
    .borderRadius(AppTheme.radius.lg)
    .backgroundColor(this.materialOn() ? this.colors().transparent : this.container())
    .systemMaterial(AppMaterial.resolve(this.material, true))
    .border(this.materialOn()
      ? { width: 0, color: this.colors().transparent }
      : (this.variant === Md3CardVariant.Outlined
        ? { width: 1, color: this.colors().outlineVariant }
        : { width: 0, color: this.colors().transparent }))
    .shadow(this.variant === Md3CardVariant.Elevated
      ? {
        radius: AppTheme.elevation.level2.radius,
        color: AppTheme.elevation.level2.color,
        offsetY: AppTheme.elevation.level2.offsetY
      }
      : {
        radius: AppTheme.elevation.level1.radius,
        color: this.colors().transparent,
        offsetY: AppTheme.elevation.level1.offsetY
      })
    .opacity(this.isEnabled ? 1 : 0.5)
    .scale(this.pressed ? { x: 0.99, y: 0.99 } : { x: 1, y: 1 })
    .onTouch((event: TouchEvent) => {
      if (!this.isEnabled) {
        return;
      }
      if (event.type === TouchType.Down) {
        this.pressIn();
      } else if (event.type === TouchType.Up || event.type === TouchType.Cancel) {
        this.pressOut();
      }
    })
    .onClick(() => {
      if (this.isEnabled) {
        this.onTap();
      }
    })
  }
}
