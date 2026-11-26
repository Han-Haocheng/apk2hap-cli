package io.legado.app.data.entities.rule

import com.google.gson.JsonDeserializationContext
import com.google.gson.JsonDeserializer
import com.google.gson.JsonElement
import java.lang.reflect.Type

// 最小替身：GsonExtensions 只按类型注册这些反序列化器，字段不参与本切片
class BookInfoRule {
    companion object {
        val jsonDeserializer: JsonDeserializer<BookInfoRule> = object : JsonDeserializer<BookInfoRule> {
            override fun deserialize(json: JsonElement, typeOfT: Type, context: JsonDeserializationContext?): BookInfoRule = BookInfoRule()
        }
    }
}

class ContentRule {
    companion object {
        val jsonDeserializer: JsonDeserializer<ContentRule> = object : JsonDeserializer<ContentRule> {
            override fun deserialize(json: JsonElement, typeOfT: Type, context: JsonDeserializationContext?): ContentRule = ContentRule()
        }
    }
}

class ExploreRule {
    companion object {
        val jsonDeserializer: JsonDeserializer<ExploreRule> = object : JsonDeserializer<ExploreRule> {
            override fun deserialize(json: JsonElement, typeOfT: Type, context: JsonDeserializationContext?): ExploreRule = ExploreRule()
        }
    }
}

class ReviewRule {
    companion object {
        val jsonDeserializer: JsonDeserializer<ReviewRule> = object : JsonDeserializer<ReviewRule> {
            override fun deserialize(json: JsonElement, typeOfT: Type, context: JsonDeserializationContext?): ReviewRule = ReviewRule()
        }
    }
}

class SearchRule {
    companion object {
        val jsonDeserializer: JsonDeserializer<SearchRule> = object : JsonDeserializer<SearchRule> {
            override fun deserialize(json: JsonElement, typeOfT: Type, context: JsonDeserializationContext?): SearchRule = SearchRule()
        }
    }
}

class TocRule {
    companion object {
        val jsonDeserializer: JsonDeserializer<TocRule> = object : JsonDeserializer<TocRule> {
            override fun deserialize(json: JsonElement, typeOfT: Type, context: JsonDeserializationContext?): TocRule = TocRule()
        }
    }
}
