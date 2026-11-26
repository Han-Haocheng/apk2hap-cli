package splitties.init

import java.io.File

/** 边界替身：闭包只用 appCtx.filesDir。真实 splitties 提供的是 Application Context。 */
object appCtx {
    var filesDir: File = File(".")
}
