package kotlinx.coroutines.channels

/** 边界替身（boundary stub）：闭包只用 DROP_OLDEST 这一个常量。 */
enum class BufferOverflow {
    SUSPEND,
    DROP_OLDEST,
    DROP_LATEST,
}
