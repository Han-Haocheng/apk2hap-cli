package kotlinx.coroutines.flow

// 最小替身：仓库只把 dao 的 Flow 原样返回，不收集；这里只需要可解析的类型
interface Flow<T>
