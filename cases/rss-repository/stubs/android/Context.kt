package android.content

import java.io.InputStream

// 最小替身：SourceHelp 只用到 appCtx.assets.open(name)
class AssetManager {
    val files: MutableMap<String, ByteArray> = mutableMapOf()

    fun open(name: String): InputStream {
        val content = files[name] ?: throw IllegalStateException("stub assets: missing " + name)
        return content.inputStream()
    }
}

open class Context {
    val assets: AssetManager = AssetManager()
}
