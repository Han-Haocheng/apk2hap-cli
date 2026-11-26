package splitties.init

/** 替身：真实 appCtx 是 Android Context；这里把 getString 变成可注记的查表。 */
object appCtx {
    val strings = HashMap<Int, String>()

    fun getString(resId: Int): String = strings[resId] ?: ("res#" + resId)
}
