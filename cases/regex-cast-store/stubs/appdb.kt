package io.legado.app.data

import io.legado.app.data.dao.*

object appDb {
    lateinit var regexCastRuleDao: RegexCastRuleDao
    lateinit var voicePoolDao: VoicePoolDao
    lateinit var bgmPoolDao: BgmPoolDao
    lateinit var readAloudVoiceDao: ReadAloudVoiceDao
    lateinit var bookDao: BookDao
}
