package com.acme.modes

import com.acme.modes.platform.Bound

fun run(): Int {
    val local = Local()
    return Bound.now(local.value)
}
