import com.google.gson.Gson
import com.google.gson.GsonBuilder
import com.google.gson.JsonDeserializationContext
import com.google.gson.JsonDeserializer
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.google.gson.JsonSerializationContext
import com.google.gson.JsonSerializer
import com.google.gson.SerializedName
import com.google.gson.Strictness
import com.google.gson.ToNumberPolicy
import com.google.gson.reflect.TypeToken
import com.google.gson.stream.JsonWriter
import java.io.StringWriter
import java.lang.reflect.Type

/**
 * gson 共享 stub 自测（18 个断言 / 7 个场景）。
 * 只输出稳定事实：JSON 文本、类型名、异常种类；不含时间戳/路径/随机值。
 */
class PointStub {
    @field:SerializedName("x_val")
    var x: Int = 0

    var label: String? = null
}

object Main {
    private val scenarios = LinkedHashMap<String, MutableList<String>>()

    private fun rec(scenario: String, text: String) {
        scenarios.getOrPut(scenario) { mutableListOf() }.add(text)
    }

    private fun esc(value: String): String {
        val builder = StringBuilder()
        for (c in value) {
            when (c) {
                '"' -> builder.append("\\\"")
                '\\' -> builder.append("\\\\")
                '\n' -> builder.append("\\n")
                else -> if (c.code < 0x20) builder.append("\\u%04x".format(c.code)) else builder.append(c)
            }
        }
        return builder.toString()
    }

    private fun render(): String {
        val builder = StringBuilder("[")
        var first = true
        for ((name, rows) in scenarios) {
            if (!first) builder.append(',')
            first = false
            builder.append("{\"scenario\":\"").append(esc(name)).append("\",\"pages\":[")
            rows.forEachIndexed { index, row ->
                if (index > 0) builder.append(',')
                builder.append("{\"text\":\"").append(esc(row)).append("\"}")
            }
            builder.append("]}")
        }
        builder.append(']')
        return builder.toString()
    }

    private fun failure(error: Throwable): String = "threw:" + error.javaClass.simpleName

    @JvmStatic
    fun main(args: Array<String>) {
        rec("g1_json_tree", "order=" + JsonParser.parseString("{\"b\":1,\"a\":2}").toString())
        val nested = JsonParser.parseString("{\"k\":[1,{\"x\":true}]}")
        val flag = nested.getAsJsonObject().get("k").getAsJsonArray().get(1).getAsJsonObject().get("x").getAsBoolean()
        rec("g1_json_tree", "nested=" + nested.toString() + "|flag=" + flag)
        val objectNode = JsonObject()
        objectNode.addProperty("id", 7)
        objectNode.addProperty("name", "a")
        rec("g1_json_tree", "object=" + objectNode.toString())

        val point = PointStub()
        point.x = 7
        point.label = "p"
        rec("g2_binding", "serialize=" + Gson().toJson(point))
        val parsed = Gson().fromJson("{\"x_val\":5,\"label\":\"q\"}", PointStub::class.java)
        rec("g2_binding", "deserialize=" + parsed.x + "|" + parsed.label)

        val longOrDouble = GsonBuilder().setObjectToNumberStrategy(ToNumberPolicy.LONG_OR_DOUBLE).create()
        rec("g3_numbers", "long_or_double_int=" + longOrDouble.fromJson("1", Any::class.java)!!.javaClass.simpleName)
        rec("g3_numbers", "long_or_double_decimal=" + longOrDouble.fromJson("1.5", Any::class.java)!!.javaClass.simpleName)
        rec("g3_numbers", "default_int=" + Gson().fromJson("1", Any::class.java)!!.javaClass.simpleName)

        val strict = GsonBuilder().setStrictness(Strictness.STRICT).create()
        rec("g4_strictness", "strict_nan=" + try { "ok:" + strict.fromJson("NaN", Any::class.java) } catch (error: Exception) { failure(error) })
        rec("g4_strictness", "legacy_nan=" + try { "ok:" + Gson().fromJson("NaN", Any::class.java) } catch (error: Exception) { failure(error) })
        val lenient = GsonBuilder().setStrictness(Strictness.LENIENT).create()
        rec("g4_strictness", "lenient_unquoted=" + try { "ok:" + lenient.fromJson("{a:1}", Any::class.java) } catch (error: Exception) { failure(error) })
        rec("g4_strictness", "strict_unquoted=" + try { "ok:" + strict.fromJson("{a:1}", Any::class.java) } catch (error: Exception) { failure(error) })

        val withDeserializer = GsonBuilder()
            .registerTypeAdapter(PointStub::class.java, object : JsonDeserializer<PointStub> {
                override fun deserialize(json: JsonElement, typeOfT: Type, context: JsonDeserializationContext?): PointStub {
                    val result = PointStub()
                    result.x = json.getAsJsonObject().get("x_val").getAsInt() * 2
                    return result
                }
            })
            .create()
        rec("g5_adapters", "deserialize=" + withDeserializer.fromJson("{\"x_val\":4}", PointStub::class.java).x)
        val withSerializer = GsonBuilder()
            .registerTypeAdapter(PointStub::class.java, object : JsonSerializer<PointStub> {
                override fun serialize(src: PointStub, typeOfSrc: Type, context: JsonSerializationContext): JsonElement {
                    val out = JsonObject()
                    out.addProperty("doubled", src.x * 2)
                    return out
                }
            })
            .create()
        val custom = PointStub()
        custom.x = 3
        rec("g5_adapters", "serialize=" + withSerializer.toJson(custom))

        val parameterized = TypeToken.getParameterized(List::class.java, String::class.java).type
        rec("g6_token", "parameterized=" + parameterized.typeName)
        val anonymous = object : TypeToken<Map<String, Any?>>() {}
        rec("g6_token", "anonymous=" + anonymous.type.typeName)

        val stringWriter = StringWriter()
        val writer = JsonWriter(stringWriter)
        writer.setIndent("  ")
        writer.beginObject()
        writer.name("a")
        writer.value(1)
        writer.name("b")
        writer.beginArray()
        writer.value(true)
        writer.nullValue()
        writer.endArray()
        writer.endObject()
        writer.close()
        rec("g7_writer", "stream=" + stringWriter.toString().replace("\n", "\\n"))
        val pretty = GsonBuilder().setPrettyPrinting().create()
        rec("g7_writer", "pretty=" + pretty.toJson(listOf(mapOf("a" to 1))).replace("\n", "\\n"))

        println(render())
    }
}
