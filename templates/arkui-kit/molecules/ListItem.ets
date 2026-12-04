/**
 * Md3ListItem —— MD3 列表项：标题 / 副标题 / 尾部文字 / 可选分隔线 / 点击回调。
 *
 * 四态：normal / pressed / disabled / selected。
 * 约定：颜色、字号、间距全部取自 AppTheme。
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';
import { AppMaterial, MaterialRole } from '../theme/AppMaterial';

@Component
export struct Md3ListItem {
  @Prop title: string = '';
  @Prop subtitle: string = '';
  @Prop trailing: string = '';
  @Prop showChevron: boolean = true;
  @Prop showDivider: boolean = true;
  @Prop isEnabled: boolean = true;
  @Prop selected: boolean = false;
  /** 系统材质角色：默认 surface→REGULAR；interactive 打开触摸光感。 */
  @Prop material: MaterialRole = MaterialRole.Regular;

  onItemTap: () => void = () => {};

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  /** 读版本号建立 UI 依赖：ArkUI 只重建读过状态变量的元素，光靠静态 getter 切主题不会刷新。 */
  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }
  @State pressed: boolean = false;

  private materialOn(): boolean {
    return AppMaterial.resolve(this.material, true) !== undefined;
  }

  private titleColor(): string {
    return this.isEnabled ? this.colors().onSurface : this.colors().onSurfaceVariant;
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
    Column() {
      Row({ space: AppTheme.spacing.md }) {
        Column({ space: AppTheme.spacing.xs }) {
          Text(this.title)
            .fontSize(AppTheme.typography.bodyMedium.size)
            .lineHeight(AppTheme.typography.bodyMedium.lineHeight)
            .fontWeight(AppTheme.typography.titleMedium.weight)
            .fontColor(this.titleColor())
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.subtitle !== '') {
            Text(this.subtitle)
              .fontSize(AppTheme.typography.labelSmall.size)
              .lineHeight(AppTheme.typography.labelSmall.lineHeight)
              .fontColor(this.colors().onSurfaceVariant)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

        if (this.trailing !== '') {
          Text(this.trailing)
            .fontSize(AppTheme.typography.labelSmall.size)
            .lineHeight(AppTheme.typography.labelSmall.lineHeight)
            .fontColor(this.colors().onSurfaceVariant)
        }
        if (this.showChevron) {
          Text('›')
            .fontSize(AppTheme.typography.titleLarge.size)
            .lineHeight(AppTheme.typography.titleLarge.lineHeight)
            .fontColor(this.colors().onSurfaceVariant)
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      .padding({
        left: AppTheme.spacing.lg,
        right: AppTheme.spacing.lg,
        top: AppTheme.spacing.md,
        bottom: AppTheme.spacing.md
      })
      .backgroundColor(this.materialOn()
        ? (this.selected ? this.colors().secondaryContainer : this.colors().transparent)
        : (this.selected
          ? this.colors().secondaryContainer
          : (this.pressed ? this.colors().surfaceVariant : this.colors().transparent)))
      .borderRadius(AppTheme.radius.lg)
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
          this.onItemTap();
        }
      })

      if (this.showDivider) {
        Divider()
          .strokeWidth(1)
          .color(this.colors().outlineVariant)
          .margin({ left: AppTheme.spacing.lg, right: AppTheme.spacing.lg })
      }
    }
    .width('100%')
    .opacity(this.isEnabled ? 1 : 0.5)
    .systemMaterial(AppMaterial.resolve(this.material, true))
  }
}
