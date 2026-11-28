package demo

// 注释里的 isBlank() / trim() / Float.compare(a, b) 不算命中
/*
 * 块注释同样不算：s.isEmpty() 与 s.isBlank() 混用、new BigDecimal(0.1)、
 * HashMap 与 for (x in y) 也不该被当成代码。
 */
fun quote(): String = "isBlank() trim() equalsIgnoreCase toLowerCase()"

fun message(): String = "Float 与 Double 累加、instant、calendar 这些词出现在字符串里"
