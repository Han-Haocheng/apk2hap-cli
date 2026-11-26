package io.legado.app.domain.gateway

import io.legado.app.data.entities.AiArtifact

/**
 * 边界替身：只保留本切片用到的 upsertArtifact。
 * 上游接口另有 observeBookArtifacts / getCachedArtifact / getArtifactsByContentHash 三个查询方法，
 * AiTaskManager 未调用，stub 按最小面向切片收窄（README 已登记）。
 */
interface AiArtifactGateway {
    suspend fun upsertArtifact(artifact: AiArtifact)
}
