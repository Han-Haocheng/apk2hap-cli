package com.acme.modes.platform

import android.os.SystemClock
import com.acme.modes.hidden.Hidden

object Bound {
    fun now(seed: Int): Int = SystemClock.elapsedRealtime().toInt() + Hidden.value() + seed
}
