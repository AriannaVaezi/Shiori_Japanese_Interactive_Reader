package com.shiori.reader

import com.worksap.nlp.sudachi.Config
import com.worksap.nlp.sudachi.Dictionary
import com.worksap.nlp.sudachi.Tokenizer
import org.json.JSONArray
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

    fun init(dictFile: File) {
        synchronized(lock) {
            if (tokenizer != null) {
                return
            }
            require(dictFile.isFile) { "Sudachi dictionary not found: ${dictFile.absolutePath}" }
            val config = Config.defaultConfig().systemDictionary(dictFile.toPath())
            val loaded = Dictionary.load(config)
            dictionary = loaded
            tokenizer = loaded.tokenizer()
        }
    }

    private fun buildUtf16ToCodePointMap(text: String): IntArray {
        val map = IntArray(text.length + 1)
        var cpCount = 0
        var i = 0
        while (i < text.length) {
            map[i] = cpCount
            val charCount = Character.charCount(Character.codePointAt(text, i))
            if (charCount == 2 && i + 1 < text.length) {
                map[i + 1] = cpCount
            }
            cpCount++
            i += charCount
        }
        map[text.length] = cpCount
        return map
    }

    fun tokenize(text: String): Array<SudachiToken> {
        val tok = tokenizer ?: error("SudachiBridge has not been initialized.")
        if (text.isEmpty()) {
            return emptyArray()
        }
        val morphemes = synchronized(lock) {
            tok.tokenize(Tokenizer.SplitMode.C, text)
        }
        val utf16ToCp = buildUtf16ToCodePointMap(text)
        return morphemes.map { m ->
            val pos = m.partOfSpeech()
            val beginCp = utf16ToCp[m.begin().coerceIn(0, text.length)]
            val endCp = utf16ToCp[m.end().coerceIn(0, text.length)]
            SudachiToken(
                surface = m.surface(),
                dictionaryForm = m.dictionaryForm(),
                normalizedForm = m.normalizedForm(),
                readingForm = m.readingForm(),
                pos0 = pos.getOrNull(0) ?: "*",
                pos1 = pos.getOrNull(1) ?: "*",
                begin = beginCp,
                end = maxOf(beginCp, endCp),
            )
        }.toTypedArray()
    }

    fun tokenizeJson(text: String): String {
        val tok = tokenizer ?: error("SudachiBridge has not been initialized.")
        if (text.isEmpty()) {
            return "[]"
        }
        val morphemes = synchronized(lock) {
            tok.tokenize(Tokenizer.SplitMode.C, text)
        }
        val utf16ToCp = buildUtf16ToCodePointMap(text)
        val outer = JSONArray()
        for (m in morphemes) {
            val pos = m.partOfSpeech()
            val beginCp = utf16ToCp[m.begin().coerceIn(0, text.length)]
            val endCp = maxOf(beginCp, utf16ToCp[m.end().coerceIn(0, text.length)])
            val row = JSONArray()
            row.put(m.surface())
            row.put(m.dictionaryForm())
            row.put(m.normalizedForm())
            row.put(m.readingForm())
            row.put(pos.getOrNull(0) ?: "*")
            row.put(pos.getOrNull(1) ?: "*")
            row.put(beginCp)
            row.put(endCp)
            outer.put(row)
        }
        return outer.toString()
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
