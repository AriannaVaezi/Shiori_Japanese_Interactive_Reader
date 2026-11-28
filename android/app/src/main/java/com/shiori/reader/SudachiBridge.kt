package com.shiori.reader

import com.worksap.nlp.sudachi.Dictionary
import com.worksap.nlp.sudachi.DictionaryFactory
import com.worksap.nlp.sudachi.Tokenizer
import org.json.JSONObject
import java.io.File

data class SudachiToken(
    val surface: String,
    val dictionaryForm: String,
    val normalizedForm: String,
    val readingForm: String,
    val pos0: String,
    val pos1: String,
    val begin: Int,
    val end: Int,
)

class SudachiBridge private constructor() {
    @Volatile
    private var dictionary: Dictionary? = null

    @Volatile
    private var tokenizer: Tokenizer? = null

    private val lock = Any()

    @Suppress("DEPRECATION")
    fun init(dictFile: File) {
        synchronized(lock) {
            if (tokenizer != null) {
                return
            }
            require(dictFile.isFile) { "Sudachi dictionary not found: ${dictFile.absolutePath}" }
            val dictDir = dictFile.parentFile ?: File(".")
            val settingsJson = JSONObject().put("systemDict", dictFile.name).toString()
            val loaded = DictionaryFactory().create(dictDir.absolutePath, settingsJson)
            dictionary = loaded
            tokenizer = loaded.create()
        }
    }

    fun tokenize(text: String): List<SudachiToken> {
        val tok = tokenizer ?: error("SudachiBridge has not been initialized.")
        if (text.isEmpty()) {
            return emptyList()
        }
        val morphemes = synchronized(lock) {
            tok.tokenize(Tokenizer.SplitMode.C, text)
        }
        return morphemes.map { m ->
            val pos = m.partOfSpeech()
            SudachiToken(
                surface = m.surface(),
                dictionaryForm = m.dictionaryForm(),
                normalizedForm = m.normalizedForm(),
                readingForm = m.readingForm(),
                pos0 = pos.getOrNull(0) ?: "*",
                pos1 = pos.getOrNull(1) ?: "*",
                begin = m.begin(),
                end = m.end(),
            )
        }
    }

    fun close() {
        synchronized(lock) {
            tokenizer = null
            dictionary?.close()
            dictionary = null
        }
    }

    companion object {
        private val INSTANCE = SudachiBridge()

        @JvmStatic
        fun getInstance(): SudachiBridge = INSTANCE
    }
}
