package io.legado.app.help.book

import io.legado.app.data.entities.Book

/** 边界替身：按真实实现建模（逐个 type 位取反清除）。 */
fun Book.removeType(vararg types: Int) {
    types.forEach {
        type = type and it.inv()
    }
}
