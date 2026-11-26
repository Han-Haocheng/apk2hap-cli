package androidx.annotation

// 平台模式缺口（#25）：SourceType 是 include 文件且用 @IntDef
@Retention(AnnotationRetention.SOURCE)
@Target(AnnotationTarget.CLASS)
annotation class IntDef(vararg val value: Int)
