package kotlinx.coroutines.flow

class MutableStateFlow<T>(initial: T) {
    var value: T = initial
}

fun <T> MutableStateFlow<T>.asStateFlow(): MutableStateFlow<T> = this

fun <T> MutableStateFlow<T>.update(transform: (T) -> T) {
    value = transform(value)
}
