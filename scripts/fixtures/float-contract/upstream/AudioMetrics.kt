package fixtures.floatcontract

/**
 * 夹具：上游 Kotlin 侧的 Float 槽位（给 scripts/float-contract.mjs 抽表用）。
 * 覆盖 val 字段、var 字段、非 val 构造参数、可空 Float、函数 Float 参数、以及非 Float 邻居。
 */
data class AudioMetrics(
    val gain: Float = 1f,
    val peak: Float = 0f,
    val volume: Float? = null,
    val sampleCount: Int = 0,
) {
    fun scale(ratio: Float): Float = gain * ratio
}

class AudioChain(
    private val inputGain: Float = 1f,
    threshold: Float = 0.5f,
) {
    fun mix(sample: Float, factor: Float, mode: Int): Float = sample * factor + mode
}

object AudioState {
    var lastGain: Float = 1f
}
