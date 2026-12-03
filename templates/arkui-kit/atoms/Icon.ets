/**
 * Md3Icon —— 图标原子：SymbolGlyph 包装（可退回文本字形），尺寸/色调走 token。
 *
 * 用法：Md3Icon({ symbol: $r('sys.symbol.open_sidebar') })
 *       Md3Icon({ glyph: '›' })  —— 不需要系统符号表时用文本字形
 */
import { AppTheme, Md3ColorScheme } from '../theme/AppTheme';
import { Md3TextTone } from './Text';

@Component
export struct Md3Icon {
  /** 系统符号资源；默认给出一个 SDK 26 存在的符号。 */
  @Prop symbol: Resource = $r('sys.symbol.open_sidebar');
  /** 非空时优先用文本字形渲染（不依赖系统符号表）。 */
  @Prop glyph: string = '';
  /** 0 表示取 spacing.xl。 */
  @Prop iconSize: number = 0;
  @Prop tone: Md3TextTone = Md3TextTone.OnSurfaceVariant;

  @StorageProp('md3.revision') kitThemeRevision: number = 0;

  private colors(): Md3ColorScheme {
    return AppTheme.scheme(this.kitThemeRevision);
  }

  private px(): number {
    return this.iconSize > 0 ? this.iconSize : AppTheme.spacing.xl;
  }

  private colorOf(): string {
    if (this.tone === Md3TextTone.OnSurface) {
      return this.colors().onSurface;
    }
    if (this.tone === Md3TextTone.Primary) {
      return this.colors().primary;
    }
    if (this.tone === Md3TextTone.Error) {
      return this.colors().error;
    }
    return this.colors().onSurfaceVariant;
  }

  build() {
    if (this.glyph !== '') {
      Text(this.glyph)
        .fontSize(this.px())
        .lineHeight(this.px())
        .fontColor(this.colorOf())
    } else {
      SymbolGlyph(this.symbol)
        .fontSize(this.px())
        .fontColor([this.colorOf()])
    }
  }
}
