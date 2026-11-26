package io.legado.app.help.glide.progress

/**
 * 边界替身（boundary stub）：闭包只用嵌套监听器接口。真实类依赖 android.os.Handler/Looper
 * 做主线程节流，属平台边界，不进闭包。
 */
class ProgressResponseBody {
    interface InternalProgressListener {
        fun onProgress(url: String, bytesRead: Long, totalBytes: Long)
    }
}
