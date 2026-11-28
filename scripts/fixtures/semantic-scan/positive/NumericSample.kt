package demo

fun total(values: List<Double>): Double {
    var sum: Double = 0.0
    for (v in values) {
        sum += v
    }
    return sum
}

fun asFloat(x: Double): Float = x.toFloat()

fun compare(a: Double, b: Double): Int = Double.compare(a, b)

fun rounded(x: Double): Int = Math.round(x).toInt()
