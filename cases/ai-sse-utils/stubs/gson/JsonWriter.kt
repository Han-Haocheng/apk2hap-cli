package com.google.gson.stream

import java.io.Writer

class JsonWriter(private val writer: Writer) {
    fun setIndent(indent: String) {}

    fun beginArray() {}

    fun endArray() {}

    fun value(v: String?) {}

    fun close() {
        writer.close()
    }
}
