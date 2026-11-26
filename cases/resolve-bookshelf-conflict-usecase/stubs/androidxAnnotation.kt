package androidx.annotation

/** 边界替身：BookType.kt 用 @IntDef 标注类型位（纯标记，无运行时行为）。 */
@Retention(AnnotationRetention.BINARY)
@Target(AnnotationTarget.ANNOTATION_CLASS)
annotation class IntDef(vararg val value: Int, val flag: Boolean = false)
