/**
 * Md3Text —— 排版原子：五档 type scale（label/body/title/headline），颜色走语义 tone。
 *
 * 四态：normal / tone 变体（onSurface / onSurfaceVariant / primary / error / onPrimary / onSecondaryContainer）。
 * 约定：字号/行高/字重/颜色全部来自 token；调用方不写字面量。
 */
import { AppTheme, Md3ColorScheme, Md3TypeScale } from '../theme/AppTheme';

export enum Md3TextScale {
  LabelSmall = 0,
  BodyMedium = 1,
  TitleMedium = 2,
  TitleLarge = 3,
  HeadlineSmall = 4
}

export enum Md3TextTone {
  OnSurface = 0,
  OnSurfaceVariant = 1,
  Primary = 2,
  Error = 3,
  OnPrimary = 4,
  OnSecondaryContainer = 5
}

@Component
export struct Md3Text {
  @Prop content: string = '';
  @Prop textScale: Md3TextScale = Md3TextScale.BodyMedium;
  @Prop tone: Md3TextTone = Md3TextTone.OnSurface;
  @Prop horizontalAlign: TextAlign = TextAlign.Start;
  @Prop maxTextLines: number = 0;

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  private typeOf(): Md3TypeScale {
    if (this.textScale === Md3TextScale.LabelSmall) {
      return AppTheme.typography.labelSmall;
    }
    if (this.textScale === Md3TextScale.TitleMedium) {
      return AppTheme.typography.titleMedium;
    }
    if (this.textScale === Md3TextScale.TitleLarge) {
      return AppTheme.typography.titleLarge;
    }
    if (this.textScale === Md3TextScale.HeadlineSmall) {
      return AppTheme.typography.headlineSmall;
    }
    return AppTheme.typography.bodyMedium;
  }

  private colorOf(): string {
    if (this.tone === Md3TextTone.OnSurfaceVariant) {
      return this.colors().onSurfaceVariant;
    }
    if (this.tone === Md3TextTone.Primary) {
      return this.colors().primary;
    }
    if (this.tone === Md3TextTone.Error) {
      return this.colors().error;
    }
    if (this.tone === Md3TextTone.OnPrimary) {
      return this.colors().onPrimary;
    }
    if (this.tone === Md3TextTone.OnSecondaryContainer) {
      return this.colors().onSecondaryContainer;
    }
    return this.colors().onSurface;
  }

  build() {
    Text(this.content)
      .fontSize(this.typeOf().size)
      .lineHeight(this.typeOf().lineHeight)
      .fontWeight(this.typeOf().weight)
      .fontColor(this.colorOf())
      .textAlign(this.horizontalAlign)
      .maxLines(this.maxTextLines === 0 ? 999 : this.maxTextLines)
  }
}
