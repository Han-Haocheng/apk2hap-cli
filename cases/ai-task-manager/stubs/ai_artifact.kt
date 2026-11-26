package io.legado.app.data.entities

/**
 * 边界替身：与上游 AiArtifact.kt 同形（字段/默认值/STATUS_* 常量一致），去掉 Room 注解（@Entity/@Index/@PrimaryKey）。
 * 上游文件被 extract-closure 归为 coupled（Room 平台耦合），故按 manualExtractions 以纯数据类替身进入 golden。
 * createdAt/updatedAt 保留 System.currentTimeMillis() 语义，但 harness 不打印时间。
 */
data class AiArtifact(
    val id: String,
    val taskType: String,
    val bookUrl: String,
    val chapterIndex: Int? = null,
    val contentHash: String,
    val promptHash: String,
    val modelProfileId: String,
    val status: Int = STATUS_PENDING,
    val output: String? = null,
    val errorMessage: String? = null,
    val schemaVersion: Int = 1,
    val createdAt: Long = System.currentTimeMillis(),
    val updatedAt: Long = System.currentTimeMillis(),
) {
    companion object {
        const val STATUS_PENDING = 0
        const val STATUS_RUNNING = 1
        const val STATUS_SUCCESS = 2
        const val STATUS_FAILED = 3
    }
}
