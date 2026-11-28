package com.shiori.reader

import android.content.Context
import android.os.Build
import android.os.Environment
import java.io.File

object ShioriPaths {
    data class Paths(
        val userRoot: File,
        val booksDir: File,
        val mangaDir: File,
        val modelsDir: File,
        val internalDataDir: File,
        val jamdictFile: File,
        val sudachiDicFile: File,
        val staticDir: File,
        val saveFile: File,
        val llamaServerBin: File?,
    )

    fun hasSharedStorageAccess(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            true
        }
    }

    fun resolve(context: Context): Paths {
        val userRoot = if (hasSharedStorageAccess()) {
            File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS),
                "Shiori",
            )
        } else {
            context.getExternalFilesDir("Shiori") ?: File(context.filesDir, "Shiori")
        }

        val booksDir = File(userRoot, "books")
        val mangaDir = File(userRoot, "manga")
        val modelsDir = File(userRoot, "models")
        val userDataDir = File(userRoot, "data")

        val internalDataDir = File(context.filesDir, "data")
        val internalSudachiDir = File(context.filesDir, "sudachi")
        val staticDir = File(context.filesDir, "static")

        listOf(userRoot, booksDir, mangaDir, modelsDir, userDataDir, internalDataDir, internalSudachiDir, staticDir)
            .forEach { it.mkdirs() }

        val externalJamdict = File(userDataDir, "jamdict.db")
        val internalJamdict = File(internalDataDir, "jamdict.db")
        val jamdictFile = if (externalJamdict.isFile && externalJamdict.length() > 1_000_000L) {
            externalJamdict
        } else {
            internalJamdict
        }

        val externalSudachi = File(userDataDir, "system.dic")
        val internalSudachi = File(internalSudachiDir, "system.dic")
        val sudachiDicFile = if (externalSudachi.isFile && externalSudachi.length() > 1_000_000L) {
            externalSudachi
        } else {
            internalSudachi
        }

        val saveFile = File(userRoot, "shiori_save.json")
        val nativeBin = File(context.applicationInfo.nativeLibraryDir, "libllama_server.so")
        val llamaServerBin = if (nativeBin.isFile) nativeBin else null

        return Paths(
            userRoot = userRoot,
            booksDir = booksDir,
            mangaDir = mangaDir,
            modelsDir = modelsDir,
            internalDataDir = internalDataDir,
            jamdictFile = jamdictFile,
            sudachiDicFile = sudachiDicFile,
            staticDir = staticDir,
            saveFile = saveFile,
            llamaServerBin = llamaServerBin,
        )
    }
}
