package androidx.room

/** 边界替身：闭包内的 ReadAloudAudioDownload 带 @Entity（Room 注解，纯标记，无运行时行为）。 */
@Retention(AnnotationRetention.BINARY)
@Target(AnnotationTarget.CLASS)
annotation class Entity(
    val tableName: String = "",
    val primaryKeys: Array<String> = [],
)
