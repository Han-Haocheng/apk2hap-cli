package io.legado.app.domain.usecase

import io.legado.app.data.dao.BookChapterDao
import io.legado.app.data.dao.BookSourceDao
import io.legado.app.data.entities.BookChapter
import io.legado.app.data.entities.BookSource
import io.legado.app.data.entities.SearchBook
import io.legado.app.domain.model.ContentQualityConfig
import io.legado.app.domain.model.ContentQualityProgress
import io.legado.app.domain.model.ContentQualityResult
import io.legado.app.model.webBook.WebBook
import kotlin.coroutines.Continuation
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.startCoroutine

/** golden harness for CheckBookContentQualityUseCase（纯函数 + 可编程抓取钩子）。 */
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

    private fun <T> runBlocking(block: suspend () -> T): T {
        var value: Any? = null
        var failure: Throwable? = null
        var done = false
        block.startCoroutine(
            Continuation(EmptyCoroutineContext) { result ->
                done = true
                if (result.isSuccess) value = result.getOrNull() else failure = result.exceptionOrNull()
            },
        )
        if (!done) throw IllegalStateException("suspended unexpectedly")
        val thrown = failure
        if (thrown != null) throw thrown
        @Suppress("UNCHECKED_CAST")
        return value as T
    }

    private class SourceDao(private val source: BookSource?) : BookSourceDao {
        val origins = mutableListOf<String>()

        override suspend fun getBookSource(origin: String): BookSource? {
            origins.add(origin)
            return source
        }
    }

    private object EmptyChapterDao : BookChapterDao

    private fun toc(size: Int): List<BookChapter> = (1..size).map { BookChapter("u" + it, "Chapter " + it, it) }

    private fun book(
        url: String = "b1",
        origin: String = "s1",
        originName: String = "Source 1",
        name: String = "Book One",
        tocUrl: String = "toc",
    ): SearchBook = SearchBook(
        bookUrl = url,
        origin = origin,
        originName = originName,
        name = name,
        author = "Author",
        tocUrl = tocUrl,
    )

    private fun resultLine(result: ContentQualityResult): String =
        "result=" + result.bookKey + "|src=" + result.sourceName + "|s=" + result.sampledChapterCount +
            "|m=" + result.matchedChapterCount + "|h=" + result.keywordHits + "|x=" + result.excluded +
            "|err=" + (result.errorMessage ?: "none")

    private fun useCase(source: BookSource? = BookSource("s1", "Source 1")): Pair<CheckBookContentQualityUseCase, SourceDao> {
        val dao = SourceDao(source)
        return Pair(CheckBookContentQualityUseCase(GetChapterContentUseCase(dao, EmptyChapterDao)), dao)
    }

    private fun progressLine(p: ContentQualityProgress): String =
        "stage=" + p.stage + "/" + p.processedBooks + "/" + p.totalBooks + "/" + p.currentBookName

    private fun resetWebBook() {
        WebBook.infoCalls = mutableListOf()
        WebBook.tocProvider = { emptyList() }
        WebBook.tocFailure = null
        WebBook.contentProvider = { _, _ -> "" }
        WebBook.contentFailure = null
    }

    @JvmStatic
    fun main(args: Array<String>) {
        val config = ContentQualityConfig("1-2", listOf("sword"), 0)

        // s1 命中统计：清洗 HTML、大小写不敏感、按章计命中
        run {
            resetWebBook()
            WebBook.tocProvider = { toc(3) }
            WebBook.contentProvider = { _, chapter ->
                if (chapter.index == 1) "<p>a Sword appeared</p>" else "nothing here"
            }
            val (useCase, _) = useCase()
            val progress = mutableListOf<String>()
            val recorder: suspend (ContentQualityProgress) -> Unit = { p -> progress.add(progressLine(p)) }
            val results = runBlocking { useCase.execute(listOf(book()), config, recorder) }
            rec("s1_basic_hits", resultLine(results[0]))
            rec("s1_basic_hits", "progress=" + progress.joinToString(","))
            rec("s1_basic_hits", "tocInfo=" + WebBook.infoCalls.size)
        }

        // s2 章节数不足：spec 上界超过目录长度
        run {
            resetWebBook()
            WebBook.tocProvider = { toc(2) }
            val (useCase, _) = useCase()
            val results = runBlocking {
                useCase.execute(listOf(book()), ContentQualityConfig("1-5", listOf("sword"), 0)) { }
            }
            rec("s2_toc_too_small", resultLine(results[0]))
        }

        // s3 没有可检测的章节：解析出的索引全部越界
        run {
            resetWebBook()
            WebBook.tocProvider = { toc(3) }
            val (useCase, _) = useCase()
            val results = runBlocking {
                useCase.execute(listOf(book()), ContentQualityConfig("abc", listOf("sword"), 0)) { }
            }
            rec("s3_empty_indices", resultLine(results[0]))
        }

        // s4 单章抓取失败：跳过该章，不判排除
        run {
            resetWebBook()
            WebBook.tocProvider = { toc(2) }
            WebBook.contentFailure = IllegalStateException("network down")
            val (useCase, _) = useCase()
            val results = runBlocking {
                useCase.execute(listOf(book()), ContentQualityConfig("1-2", listOf("sword"), 0)) { }
            }
            rec("s4_content_failure", resultLine(results[0]))
        }

        // s5 目录拉取失败：只记录原因，不判排除
        run {
            resetWebBook()
            WebBook.tocFailure = IllegalStateException("toc boom")
            val (useCase, _) = useCase()
            val results = runBlocking {
                useCase.execute(listOf(book()), ContentQualityConfig("1-2", listOf("sword"), 0)) { }
            }
            rec("s5_toc_failure", resultLine(results[0]))
        }

        // s6 书源不存在：错误信息来自异常
        run {
            resetWebBook()
            WebBook.tocProvider = { toc(3) }
            val (useCase, dao) = useCase(source = null)
            val results = runBlocking {
                useCase.execute(listOf(book()), ContentQualityConfig("1-2", listOf("sword"), 0)) { }
            }
            rec("s6_missing_source", resultLine(results[0]))
            rec("s6_missing_source", "origins=" + dao.origins.joinToString(","))
        }

        // s7 正文清洗：去标签、折叠空白、跳过头部字符
        rec("s7_clean_content", "plain=" + CheckBookContentQualityUseCase.cleanContent("<p>Hello   <b>World</b></p>", 0))
        rec("s7_clean_content", "skip3=" + CheckBookContentQualityUseCase.cleanContent("<p>Hello   <b>World</b></p>", 3))
        rec("s7_clean_content", "negative=" + CheckBookContentQualityUseCase.cleanContent("  abc  ", -5))
        rec("s7_clean_content", "empty=" + CheckBookContentQualityUseCase.cleanContent("", 0))

        // s8 章节区间解析：区间/波浪号/中文分隔/去重/越界
        rec("s8_parse_indices", "range=" + CheckBookContentQualityUseCase.parseChapterIndices("1-3,5", 10))
        rec("s8_parse_indices", "wave=" + CheckBookContentQualityUseCase.parseChapterIndices("1~2", 5))
        rec("s8_parse_indices", "cn=" + CheckBookContentQualityUseCase.parseChapterIndices("3至4", 5))
        rec("s8_parse_indices", "reverse=" + CheckBookContentQualityUseCase.parseChapterIndices("4-2", 5))
        rec("s8_parse_indices", "oob=" + CheckBookContentQualityUseCase.parseChapterIndices("9-12", 3))
        rec("s8_parse_indices", "dedupe=" + CheckBookContentQualityUseCase.parseChapterIndices("1-2,2-3", 5))
        rec("s8_parse_indices", "none=" + CheckBookContentQualityUseCase.parseChapterIndices("abc", 5))
        rec("s8_parse_indices", "zero=" + CheckBookContentQualityUseCase.parseChapterIndices("1-2", 0))

        // s9 关键词计数：大小写不敏感、空白关键词、重叠步进
        rec("s9_count", "mixed=" + CheckBookContentQualityUseCase.countOccurrences("Sword sword SWORD", "sword"))
        rec("s9_count", "blank=" + CheckBookContentQualityUseCase.countOccurrences("sword", "   "))
        rec("s9_count", "empty=" + CheckBookContentQualityUseCase.countOccurrences("", "sword"))
        rec("s9_count", "overlap=" + CheckBookContentQualityUseCase.countOccurrences("aaaa", "aa"))

        // s10 来源名回退：originName 为空时用 origin
        run {
            resetWebBook()
            WebBook.tocProvider = { toc(3) }
            val (useCase, _) = useCase()
            val blank = runBlocking {
                useCase.execute(listOf(book(originName = "")), ContentQualityConfig("1-1", listOf("sword"), 0)) { }
            }
            rec("s10_source_name", "blank=" + resultLine(blank[0]))
            val named = runBlocking {
                useCase.execute(listOf(book(originName = "Named")), ContentQualityConfig("1-1", listOf("sword"), 0)) { }
            }
            rec("s10_source_name", "named=" + resultLine(named[0]))
        }

        // s11 进度阶段顺序（单本）
        run {
            resetWebBook()
            WebBook.tocProvider = { toc(2) }
            WebBook.contentProvider = { _, _ -> "sword" }
            val (useCase, _) = useCase()
            val progress = mutableListOf<String>()
            runBlocking {
                useCase.execute(listOf(book()), ContentQualityConfig("1-1", listOf("sword"), 0)) { p ->
                    progress.add(p.stage.toString())
                }
            }
            rec("s11_progress_stages", "stages=" + progress.joinToString(","))
        }

        // s12 多本书：结果顺序与进度计数
        run {
            resetWebBook()
            WebBook.tocProvider = { toc(3) }
            WebBook.contentProvider = { b, _ -> if (b.bookUrl == "b2") "sword" else "none" }
            val (useCase, _) = useCase()
            val progress = mutableListOf<String>()
            val results = runBlocking {
                useCase.execute(
                    listOf(book(url = "b1", name = "First"), book(url = "b2", name = "Second")),
                    ContentQualityConfig("1-1", listOf("sword"), 0),
                ) { p -> progress.add(p.processedBooks.toString() + "/" + p.totalBooks.toString()) }
            }
            rec("s12_multi_books", "count=" + results.size)
            rec("s12_multi_books", resultLine(results[0]))
            rec("s12_multi_books", resultLine(results[1]))
            rec("s12_multi_books", "progress=" + progress.joinToString(","))
        }

        // s13 tocUrl 为空才先拉书籍信息
        run {
            resetWebBook()
            WebBook.tocProvider = { toc(2) }
            val (useCase, _) = useCase()
            runBlocking { useCase.execute(listOf(book(tocUrl = "")), ContentQualityConfig("1-1", listOf("sword"), 0)) { } }
            rec("s13_toc_url_empty", "emptyTocUrl=" + WebBook.infoCalls.joinToString(","))
            WebBook.infoCalls = mutableListOf()
            runBlocking { useCase.execute(listOf(book(tocUrl = "toc")), ContentQualityConfig("1-1", listOf("sword"), 0)) { } }
            rec("s13_toc_url_empty", "withTocUrl=" + WebBook.infoCalls.size)
        }

        println(render())
    }
}
