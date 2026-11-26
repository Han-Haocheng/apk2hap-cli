package androidx.annotation

/** 边界替身：闭包内的 TranslationCache 带 @Keep（androidx 注解，纯标记，无运行时行为）。 */
@Retention(AnnotationRetention.BINARY)
@Target(
    AnnotationTarget.CLASS,
    AnnotationTarget.FUNCTION,
    AnnotationTarget.PROPERTY,
    AnnotationTarget.FIELD,
)
annotation class Keep
