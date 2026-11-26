package io.legado.app.ui.book.read.pageestimate

import io.legado.app.data.InMemoryExactChapterPageCountDao
import io.legado.app.data.appDb
import io.legado.app.data.entities.ExactChapterPageCountEntity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlin.math.roundToInt

object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()

    private fun rec(scenario: String, s: String) {
        scenarios.getOrPut(scenario) { mutableListOf() }.add(s)
    }

    private fun esc(s: String): String {
        val b = StringBuilder()
        for (c in s) {
            when (c) {
                '"' -> b.append("\\\"")
                '\\' -> b.append("\\\\")
                '\n' -> b.append("\\n")
                else -> if (c.code < 0x20) b.append("\\u%04x".format(c.code)) else b.append(c)
            }
        }
        return b.toString()
    }

    private fun render(): String {
        val sb = StringBuilder("[")
        var first = true
        for ((name, rows) in scenarios) {
            if (!first) sb.append(',')
            first = false
            sb.append("{\"scenario\":\"").append(esc(name)).append("\",\"pages\":[")
            rows.forEachIndexed { i, row ->
                if (i > 0) sb.append(',')
                sb.append("{\"text\":\"").append(esc(row)).append("\"}")
            }
            sb.append("]}")
        }
        sb.append(']')
        return sb.toString()
    }

    private fun hex(value: Long): String = value.toULong().toString(16)

    private fun config(): PageEstimateConfig = PageEstimateConfig(
        readerType = 1,
        textSizePx = 40f,
        textHeightPx = 60f,
        lineSpacingPx = 10f,
        paragraphSpacingPx = 20f,
        titleTextSizePx = 44f,
        titleTextHeightPx = 64f,
        titleLineSpacingPx = 8f,
        titleTopSpacingPx = 30f,
        titleBottomSpacingPx = 30f,
        endPaddingPx = 100f,
        contentWidthPx = 1000,
        contentHeightPx = 1600,
        fontKey = "f1",
        titleFontKey = "t1",
        letterSpacing = 0.5f,
        paragraphIndent = "\\u3000",
        titleMode = 2,
        doublePage = false,
        useZhLayout = true,
        textFullJustify = true,
        imageLayoutKey = "img",
        contentKey = "c1",
        titleLayoutKey = "tl",
        adaptSpecialStyle = true,
    )

    private fun chapters(): List<ChapterLengthInfo> = listOf(
        ChapterLengthInfo(0, "c0", titleLength = 4, includeTitle = true, contentLength = 1500, contentHash = 11L),
        ChapterLengthInfo(1, "c1", titleLength = 6, includeTitle = true, contentLength = 3000, contentHash = 22L),
        ChapterLengthInfo(2, "c2", titleLength = 3, includeTitle = false, contentLength = 800, contentHash = 33L),
        ChapterLengthInfo(3, "c3", titleLength = 5, includeTitle = true, contentLength = null, contentHash = null),
    )

    private class RecordingMetrics : PageEstimateMetrics {
        val items = ArrayList<PageEstimateMetric>()
        override fun record(metric: PageEstimateMetric) {
            items.add(metric)
        }
    }

    private fun cal(c: PageEstimateCalibration): String =
        "fitted=" + c.fitted + "|n=" + c.sampleCount +
            "|slope=" + (c.slope * 1000f).roundToInt() +
            "|intercept=" + (c.intercept * 1000f).roundToInt()

    private fun state(s: WholeBookPageState?): String {
        if (s == null) return "null"
        return "cur=" + s.currentPage + "/" + s.totalPages +
            "|chap=" + s.chapterPage + "/" + s.chapterPageCount +
            "|exact=" + s.currentChapterExact +
            "|prev=" + s.allPreviousChaptersExact +
            "|est=" + s.estimated
    }

    private fun bucketLine(store: InMemoryPageEstimateCalibrationStore): String =
        store.buckets().joinToString(";") { bucket -> "b" + hex(bucket) + "{" + cal(store.get(bucket)) + "}" }

    private fun counts(index: WholeBookPageIndex, chapterCount: Int): String {
        val parts = ArrayList<String>()
        for (i in 0 until chapterCount) parts.add((index.getChapterPageCount(i) ?: -1).toString())
        return parts.joinToString(",")
    }

    @JvmStatic
    fun main(args: Array<String>) {
        // s1 估算完成：签名/桶、未知长度回退、初始页数
        val dao1 = InMemoryExactChapterPageCountDao()
        appDb.exactChapterPageCountDao = dao1
        val metrics1 = RecordingMetrics()
        val cal1 = InMemoryPageEstimateCalibrationStore()
        var changed1 = 0
        val coord1 = WholeBookPageCoordinator(
            scope = CoroutineScope(Dispatchers.Default),
            calibrationStore = cal1,
            exactPageCountStore = RoomExactChapterPageCountStore,
            metrics = metrics1,
            onStateChanged = { changed1++ },
        )
        val cfg = config()
        val gen1 = coord1.requestEstimate(cfg, "book-1", chapterLoader = { chapters() })
        rec("s1_estimate_total", "gen=" + gen1 + "|has=" + coord1.hasEstimate() +
            "|sig=" + hex(cfg.layoutSignature) + "|bucket=" + hex(cfg.calibrationBucket))
        rec("s1_estimate_total", "state0=" + state(coord1.getState(0, 0)) + "|state3=" + state(coord1.getState(3, 0)))
        val m1 = metrics1.items.last() as PageEstimateMetric.EstimateCompleted
        rec("s1_estimate_total", "metric=chapters:" + m1.chapterCount + ",known:" + m1.knownLengthCount +
            ",total:" + m1.totalPages + ",cal{" + cal(m1.calibration) + "}")
        rec("s1_estimate_total", "changed=" + changed1)

        // s2 单章校正：精确页数、样本累积、误差度量
        coord1.correctChapter(2, 3, gen1)
        rec("s2_correct_chapter", "state2=" + state(coord1.getState(2, 0)))
        rec("s2_correct_chapter", "state1=" + state(coord1.getState(1, 0)))
        val m2 = metrics1.items.last() as PageEstimateMetric.ChapterCorrected
        rec("s2_correct_chapter", "metric=idx:" + m2.chapterIndex + ",est:" + m2.estimatedPages +
            ",real:" + m2.realPages + ",abs:" + m2.absoluteError + ",after{" + cal(m2.calibrationAfter) + "}")
        rec("s2_correct_chapter", "changed=" + changed1 + "|saved=" + dao1.rows.size)

        // s3 四次校正后拟合生效
        coord1.correctChapter(0, 5, gen1)
        coord1.correctChapter(1, 8, gen1)
        coord1.correctChapter(3, 5, gen1)
        rec("s3_fitted", "buckets=" + bucketLine(cal1))
        rec("s3_fitted", "state0=" + state(coord1.getState(0, 0)) + "|state3=" + state(coord1.getState(3, 0)))
        rec("s3_fitted", "saved=" + dao1.rows.size + "|changed=" + changed1)

        // s4 长度更新（未精确章）：重估 + 二次更新无变化
        val dao4 = InMemoryExactChapterPageCountDao()
        appDb.exactChapterPageCountDao = dao4
        var changed4 = 0
        val coord4 = WholeBookPageCoordinator(
            scope = CoroutineScope(Dispatchers.Default),
            calibrationStore = InMemoryPageEstimateCalibrationStore(),
            exactPageCountStore = RoomExactChapterPageCountStore,
            onStateChanged = { changed4++ },
        )
        val gen4 = coord4.requestEstimate(cfg, "book-4", chapterLoader = { chapters() })
        val before4 = coord4.getState(3, 0)
        coord4.updateChapterLength(3, 5000, gen4)
        rec("s4_update_length", "before=" + state(before4) + "|after=" + state(coord4.getState(3, 0)))
        rec("s4_update_length", "beforeCount=" + before4?.chapterPageCount + "|afterCount=" + coord4.getState(3, 0)?.chapterPageCount)
        val changedAfterFirst = changed4
        coord4.updateChapterLength(3, 5000, gen4)
        rec("s4_update_length", "changed=" + changed4 + "|noopDelta=" + (changed4 - changedAfterFirst))

        // s5 内容哈希变化使精确章失效
        val dao5 = InMemoryExactChapterPageCountDao()
        appDb.exactChapterPageCountDao = dao5
        val coord5 = WholeBookPageCoordinator(
            scope = CoroutineScope(Dispatchers.Default),
            calibrationStore = InMemoryPageEstimateCalibrationStore(),
            exactPageCountStore = RoomExactChapterPageCountStore,
        )
        val gen5 = coord5.requestEstimate(cfg, "book-5", chapterLoader = { chapters() })
        coord5.correctChapter(1, 9, gen5)
        rec("s5_invalidate_exact", "exactBefore=" + coord5.isChapterExact(1, gen5) + "|" + state(coord5.getState(1, 0)))
        coord5.updateChapterContent(1, 3000, 99L, gen5)
        rec("s5_invalidate_exact", "exactAfter=" + coord5.isChapterExact(1, gen5) + "|" + state(coord5.getState(1, 0)))
        rec("s5_invalidate_exact", "deleted=" + dao5.deletedChapterIds.joinToString(",") + "|saved=" + dao5.rows.size)

        // s6 初始化前的待应用校正
        val dao6 = InMemoryExactChapterPageCountDao()
        appDb.exactChapterPageCountDao = dao6
        val cal6 = InMemoryPageEstimateCalibrationStore()
        val coord6 = WholeBookPageCoordinator(
            scope = CoroutineScope(Dispatchers.Default),
            calibrationStore = cal6,
            exactPageCountStore = RoomExactChapterPageCountStore,
        )
        val gen6 = coord6.requestEstimate(cfg, "book-6", chapterLoader = {
            coord6.correctChapter(0, 5, coord6.generation)
            chapters()
        })
        rec("s6_pending_correction", "gen=" + gen6 + "|" + state(coord6.getState(0, 0)))
        rec("s6_pending_correction", "buckets=" + bucketLine(cal6))

        // s7 初始化前的待应用长度更新
        val dao7 = InMemoryExactChapterPageCountDao()
        appDb.exactChapterPageCountDao = dao7
        val coord7 = WholeBookPageCoordinator(
            scope = CoroutineScope(Dispatchers.Default),
            calibrationStore = InMemoryPageEstimateCalibrationStore(),
            exactPageCountStore = RoomExactChapterPageCountStore,
        )
        val gen7 = coord7.requestEstimate(cfg, "book-7", chapterLoader = {
            coord7.updateChapterLength(2, 4000, coord7.generation)
            chapters()
        })
        rec("s7_pending_length", "gen=" + gen7 + "|" + state(coord7.getState(2, 0)))
        rec("s7_pending_length", "state3=" + state(coord7.getState(3, 0)))

        // s8 无内容长度、无回退长度 → DEFAULT_CHAPTER_LENGTH
        val coord8 = WholeBookPageCoordinator(
            scope = CoroutineScope(Dispatchers.Default),
            calibrationStore = InMemoryPageEstimateCalibrationStore(),
            exactPageCountStore = ExactChapterPageCountStore.None,
        )
        val gen8 = coord8.requestEstimate(cfg, "book-8", fallbackContentLength = null, chapterLoader = {
            listOf(
                ChapterLengthInfo(0, "n0", titleLength = 4, includeTitle = true, contentLength = null),
                ChapterLengthInfo(1, "n1", titleLength = 4, includeTitle = false, contentLength = null),
            )
        })
        rec("s8_default_fallback", "gen=" + gen8 + "|" + state(coord8.getState(0, 0)) + "|" + state(coord8.getState(1, 0)))

        // s9 缓存精确页数命中 + 过期条目清理
        val dao9 = InMemoryExactChapterPageCountDao()
        dao9.rows.add(
            ExactChapterPageCountEntity("book-9", "c2", 2, 33L, cfg.layoutSignature, 15, 12, 100L)
        )
        dao9.rows.add(
            ExactChapterPageCountEntity("book-9", "c1", 1, 999L, cfg.layoutSignature, 15, 20, 100L)
        )
        appDb.exactChapterPageCountDao = dao9
        val metrics9 = RecordingMetrics()
        val coord9 = WholeBookPageCoordinator(
            scope = CoroutineScope(Dispatchers.Default),
            calibrationStore = InMemoryPageEstimateCalibrationStore(),
            exactPageCountStore = RoomExactChapterPageCountStore,
            metrics = metrics9,
        )
        val gen9 = coord9.requestEstimate(cfg, "book-9", chapterLoader = { chapters() })
        rec("s9_cached_exact", "gen=" + gen9 + "|exact2=" + coord9.isChapterExact(2, gen9) + "|" + state(coord9.getState(2, 0)))
        rec("s9_cached_exact", "deleted=" + dao9.deletedChapterIds.joinToString(",") + "|rows=" + dao9.rows.size)
        val m9 = metrics9.items.last() as PageEstimateMetric.EstimateCompleted
        rec("s9_cached_exact", "total=" + m9.totalPages)

        // s10 代际守卫：旧代数校正被丢弃
        val coord10 = WholeBookPageCoordinator(
            scope = CoroutineScope(Dispatchers.Default),
            calibrationStore = InMemoryPageEstimateCalibrationStore(),
            exactPageCountStore = ExactChapterPageCountStore.None,
        )
        val genA = coord10.requestEstimate(cfg, "book-10", chapterLoader = { chapters() })
        val genB = coord10.requestEstimate(cfg, "book-10", chapterLoader = { chapters() })
        val beforeState = state(coord10.getState(2, 0))
        coord10.correctChapter(2, 99, genA)
        coord10.updateChapterLength(0, 9000, genA)
        rec("s10_generation_guard", "genA=" + genA + "|genB=" + genB + "|now=" + coord10.generation)
        rec("s10_generation_guard", "before=" + beforeState + "|after=" + state(coord10.getState(2, 0)))
        rec("s10_generation_guard", "exactOld=" + coord10.isChapterExact(2, genA) + "|exactNew=" + coord10.isChapterExact(2, genB))

        // s11 await/clear
        val coord11 = WholeBookPageCoordinator(
            scope = CoroutineScope(Dispatchers.Default),
            calibrationStore = InMemoryPageEstimateCalibrationStore(),
            exactPageCountStore = ExactChapterPageCountStore.None,
        )
        val gen11 = coord11.requestEstimate(cfg, "book-11", chapterLoader = { chapters() })
        val awaited = runBlocking { coord11.awaitInitialized(gen11) }
        val awaitedStale = runBlocking { coord11.awaitInitialized(gen11 - 1) }
        rec("s11_await_clear", "awaited=" + awaited + "|stale=" + awaitedStale + "|has=" + coord11.hasEstimate())
        coord11.clear()
        val afterClear = runBlocking { coord11.awaitInitialized(gen11) }
        rec("s11_await_clear", "cleared:has=" + coord11.hasEstimate() + "|state=" + state(coord11.getState(0, 0)) +
            "|gen=" + coord11.generation + "|awaitOld=" + afterClear)

        // s12 estimator 注入（仅测试路径）+ 冷启动 ceil
        val constant = ChapterPageEstimator { 2.5f }
        val coord12 = WholeBookPageCoordinator(
            scope = CoroutineScope(Dispatchers.Default),
            estimator = constant,
            calibrationStore = PageEstimateCalibrationStore.None,
            exactPageCountStore = ExactChapterPageCountStore.None,
        )
        val gen12 = coord12.requestEstimate(cfg, "book-12", chapterLoader = {
            listOf(
                ChapterLengthInfo(0, "x0", titleLength = 1, contentLength = 10),
                ChapterLengthInfo(1, "x1", titleLength = 1, contentLength = 10),
                ChapterLengthInfo(2, "x2", titleLength = 1, contentLength = 10),
            )
        })
        rec("s12_estimator_override", "gen=" + gen12 + "|" + state(coord12.getState(0, 0)) + "|" + state(coord12.getState(2, 0)))
        rec("s12_estimator_override", "counts=" + (0..2).mapNotNull { coord12.getState(it, 0)?.chapterPageCount }.joinToString(","))

        print(render())
    }
}
