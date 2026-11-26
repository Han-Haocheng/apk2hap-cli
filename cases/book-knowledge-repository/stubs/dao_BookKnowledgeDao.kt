package io.legado.app.data.dao

import io.legado.app.data.entities.BookCharacterEvent
import io.legado.app.data.entities.BookCharacterProfile
import io.legado.app.data.entities.BookCharacterRelation
import io.legado.app.data.entities.BookKnowledgeEntry
import io.legado.app.data.entities.BookOutlineNode

interface BookKnowledgeDao {
    suspend fun searchCharacterProfiles(bookUrl: String, query: String, limit: Int): List<BookCharacterProfile>

    suspend fun getCharacterProfiles(bookUrl: String, limit: Int): List<BookCharacterProfile>

    suspend fun getCharacterProfile(bookUrl: String, idOrName: String): BookCharacterProfile?

    suspend fun getCharacterEvents(
        bookUrl: String,
        characterId: String?,
        maxChapterIndex: Int?,
        limit: Int,
    ): List<BookCharacterEvent>

    suspend fun getCharacterRelations(bookUrl: String, characterId: String, limit: Int): List<BookCharacterRelation>

    suspend fun getBookCharacterRelations(bookUrl: String, limit: Int): List<BookCharacterRelation>

    suspend fun searchKnowledgeEntries(
        bookUrl: String,
        query: String,
        type: String?,
        chapterIndex: Int?,
        limit: Int,
    ): List<BookKnowledgeEntry>

    suspend fun getOutlineNodes(
        bookUrl: String,
        chapterIndex: Int?,
        nodeType: String?,
        limit: Int,
    ): List<BookOutlineNode>

    suspend fun upsertCharacterProfile(profile: BookCharacterProfile)

    suspend fun upsertCharacterEvent(event: BookCharacterEvent)

    suspend fun upsertCharacterRelation(relation: BookCharacterRelation)

    suspend fun upsertKnowledgeEntry(entry: BookKnowledgeEntry)

    suspend fun upsertOutlineNode(node: BookOutlineNode)

    suspend fun deleteCharacterProfile(bookUrl: String, characterId: String)

    suspend fun deleteRelationsForCharacter(characterId: String)

    suspend fun deleteEventsForCharacter(bookUrl: String, characterId: String)

    suspend fun deleteCharacterRelation(relationId: String)

    suspend fun deleteKnowledgeEntry(entryId: String)
}
