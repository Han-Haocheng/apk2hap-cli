package io.legado.app.data.repository

import io.legado.app.data.entities.readRecord.ReadRecord

/** 观测用的合并调用记录。 */
data class MergeCall(val target: ReadRecord, val sources: List<ReadRecord>)

/**
 * 替身：真实 ReadRecordRepository 是 990 行 Room 仓储，这里只保留 delegate 用到的三个方法，
 * 并用进程内字段把输入/调用暴露给 harness。
 */
class ReadRecordRepository {
    var unknownAuthorRecords: List<ReadRecord> = emptyList()
    var shelfCopies: Int = 0
    val unknownAuthorQueries = ArrayList<String>()
    val countShelfCopiesQueries = ArrayList<String>()
    val mergeCalls = ArrayList<MergeCall>()

    suspend fun getUnknownAuthorRecords(bookName: String): List<ReadRecord> {
        unknownAuthorQueries.add(bookName)
        return unknownAuthorRecords
    }

    suspend fun countShelfCopies(bookName: String, bookAuthor: String): Int {
        countShelfCopiesQueries.add(bookName + "/" + bookAuthor)
        return shelfCopies
    }

    suspend fun mergeIndependentReadRecordsInto(
        targetRecord: ReadRecord,
        sourceRecords: List<ReadRecord>,
    ): Boolean {
        mergeCalls.add(MergeCall(targetRecord, sourceRecords))
        return true
    }
}
