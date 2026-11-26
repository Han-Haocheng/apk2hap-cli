package splitties.init

import java.io.File

/** 边界替身：闭包只用 appCtx 的 externalFiles/filesDir（真实 splitties 给的是 Application Context）。 */
class StubContext {
    var filesDir: File = File(".")
    var externalFilesDir: File? = null
}

val appCtx: StubContext = StubContext()
