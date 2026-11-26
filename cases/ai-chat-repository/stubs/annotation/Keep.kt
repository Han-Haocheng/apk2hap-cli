package androidx.annotation

// 平台模式缺口（#25）：jvm platformPatterns 未覆盖 androidx.annotation.*，AiMessageParts 的 @Keep 只能打桩
@Retention(AnnotationRetention.BINARY)
@Target(AnnotationTarget.CLASS, AnnotationTarget.FUNCTION, AnnotationTarget.FIELD, AnnotationTarget.PROPERTY, AnnotationTarget.VALUE_PARAMETER)
annotation class Keep
