package okhttp3.internal.http

import okhttp3.MediaType
import okhttp3.ResponseBody
import okio.BufferedSource

// 最小替身：真实实现把 source 包成流式 body；这里一次性读空（本切片只用于解压后的 body）
class RealResponseBody(
    contentType: String?,
    contentLength: Long,
    source: BufferedSource,
) : ResponseBody(source, contentType?.let { MediaType(it) })
