package io.legado.app.ui.book.read.pageestimate

import kotlin.math.ceil
import kotlin.math.roundToInt

/**
 * 最小替身：数据类、样本累加与接口**逐行照抄**上游 PageEstimateCalibrationStore.kt（纯数学部分），
 * 只把 Android SharedPreferences 换成进程内 Map（真实实现见上游同文件 LocalPageEstimateCalibrationStore）。
 */
data class PageEstimateCalibration(
    val slope: Float = 1f,
    val intercept: Float = 0f,
    val sampleCount: Int = 0,
    val fitted: Boolean = false,
) {
    fun apply(estimatedPages: Float): Int {
        if (!estimatedPages.isFinite()) return 1
        if (!fitted) return ceil(estimatedPages).toInt().coerceAtLeast(1)
        return (slope * estimatedPages + intercept)
            .takeIf(Float::isFinite)
            ?.roundToInt()
            ?.coerceAtLeast(1)
            ?: 1
    }

    companion object {
        const val MIN_SAMPLES = 4
    }
}

interface PageEstimateCalibrationStore {
    fun get(bucket: Long): PageEstimateCalibration

    fun record(bucket: Long, estimatedPages: Float, realPages: Int): PageEstimateCalibration

    companion object {
        val None = object : PageEstimateCalibrationStore {
            override fun get(bucket: Long) = PageEstimateCalibration()

            override fun record(bucket: Long, estimatedPages: Float, realPages: Int) =
                PageEstimateCalibration()
        }
    }
}

internal data class PageEstimateSamples(
    val count: Int = 0,
    val sumX: Double = 0.0,
    val sumY: Double = 0.0,
    val sumXX: Double = 0.0,
    val sumXY: Double = 0.0,
) {
    fun plus(x: Double, y: Double): PageEstimateSamples {
        val retention = if (count >= MAX_EFFECTIVE_SAMPLES) {
            (MAX_EFFECTIVE_SAMPLES - 1).toDouble() / count
        } else {
            1.0
        }
        return PageEstimateSamples(
            count = (count + 1).coerceAtMost(MAX_EFFECTIVE_SAMPLES),
            sumX = sumX * retention + x,
            sumY = sumY * retention + y,
            sumXX = sumXX * retention + x * x,
            sumXY = sumXY * retention + x * y,
        )
    }

    fun fit(): PageEstimateCalibration {
        val cold = PageEstimateCalibration(sampleCount = count)
        if (count < PageEstimateCalibration.MIN_SAMPLES) return cold

        val determinant = count * sumXX - sumX * sumX
        if (determinant <= DEGENERATE_DETERMINANT) return cold

        val slope = (count * sumXY - sumX * sumY) / determinant
        val intercept = (sumY - slope * sumX) / count
        if (!slope.isFinite() || !intercept.isFinite()) return cold
        if (slope < MIN_SLOPE || slope > MAX_SLOPE) return cold
        if (intercept < MIN_INTERCEPT || intercept > MAX_INTERCEPT) return cold

        return PageEstimateCalibration(
            slope = slope.toFloat(),
            intercept = intercept.toFloat(),
            sampleCount = count,
            fitted = true,
        )
    }

    private companion object {
        const val MAX_EFFECTIVE_SAMPLES = 256
        const val DEGENERATE_DETERMINANT = 1e-6
        const val MIN_SLOPE = 0.3
        const val MAX_SLOPE = 3.0
        const val MIN_INTERCEPT = -2.0
        const val MAX_INTERCEPT = 5.0
    }
}

class InMemoryPageEstimateCalibrationStore : PageEstimateCalibrationStore {
    private val samples = HashMap<Long, DoubleArray>()

    override fun get(bucket: Long): PageEstimateCalibration = read(bucket).fit()

    override fun record(bucket: Long, estimatedPages: Float, realPages: Int): PageEstimateCalibration {
        if (!estimatedPages.isFinite() || estimatedPages <= 0f || realPages <= 0) return read(bucket).fit()
        val updated = read(bucket).plus(estimatedPages.toDouble(), realPages.toDouble())
        samples[bucket] = doubleArrayOf(
            updated.count.toDouble(),
            updated.sumX,
            updated.sumY,
            updated.sumXX,
            updated.sumXY,
        )
        return updated.fit()
    }

    fun sampleCount(bucket: Long): Int = read(bucket).count

    /** 已累积样本的桶（升序），供 harness 稳定打印。 */
    fun buckets(): List<Long> = samples.keys.sorted()

    private fun read(bucket: Long): PageEstimateSamples {
        val stored = samples[bucket] ?: return PageEstimateSamples()
        return PageEstimateSamples(
            count = stored[0].toInt(),
            sumX = stored[1],
            sumY = stored[2],
            sumXX = stored[3],
            sumXY = stored[4],
        )
    }
}
