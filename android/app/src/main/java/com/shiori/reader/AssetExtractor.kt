package com.shiori.reader

import android.content.Context
import android.content.res.AssetManager
import java.io.File
import java.util.zip.GZIPInputStream

object AssetExtractor {
    private const val PREFS_NAME = "shiori_assets_v1"
    private const val KEY_STATIC_VERSION = "static_version_code"

    fun ensureExtracted(
        context: Context,
        paths: ShioriPaths.Paths,
        onStatus: (String) -> Unit,
    ) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val currentVersion = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) {
            context.packageManager.getPackageInfo(context.packageName, 0).longVersionCode
        } else {
            @Suppress("DEPRECATION")
            context.packageManager.getPackageInfo(context.packageName, 0).versionCode.toLong()
        }

        val lastStaticVersion = prefs.getLong(KEY_STATIC_VERSION, -1L)
        val indexFile = File(paths.staticDir, "index.html")
        if (lastStaticVersion != currentVersion || !indexFile.isFile) {
            onStatus("Updating reader interface…")
            copyAssetDir(context.assets, "static", paths.staticDir)
            prefs.edit().putLong(KEY_STATIC_VERSION, currentVersion).apply()
        }

        extractOptionalGzipAsset(
            assets = context.assets,
            assetPath = "dict/system.dic.zbin",
            targetFile = paths.sudachiDicFile,
            label = "Extracting offline Japanese tokenizer (first launch only)…",
            onStatus = onStatus,
        )

        extractOptionalGzipAsset(
            assets = context.assets,
            assetPath = "dict/jamdict.db.zbin",
            targetFile = paths.jamdictFile,
            label = "Extracting offline JMdict dictionary (first launch only)…",
            onStatus = onStatus,
        )
    }

    private fun copyAssetDir(assets: AssetManager, assetDir: String, destDir: File) {
        val entries = assets.list(assetDir) ?: return
        if (entries.isEmpty()) {
            destDir.parentFile?.mkdirs()
            assets.open(assetDir).use { input ->
                destDir.outputStream().use { output ->
                    input.copyTo(output, bufferSize = 64 * 1024)
                }
            }
            return
        }
        destDir.mkdirs()
        for (entry in entries) {
            val childAsset = "$assetDir/$entry"
            val childDest = File(destDir, entry)
            val subEntries = assets.list(childAsset)
            if (!subEntries.isNullOrEmpty()) {
                copyAssetDir(assets, childAsset, childDest)
            } else {
                assets.open(childAsset).use { input ->
                    childDest.outputStream().use { output ->
                        input.copyTo(output, bufferSize = 64 * 1024)
                    }
                }
            }
        }
    }

    private fun extractOptionalGzipAsset(
        assets: AssetManager,
        assetPath: String,
        targetFile: File,
        label: String,
        onStatus: (String) -> Unit,
    ) {
        if (targetFile.isFile && targetFile.length() > 1_000_000L) {
            return
        }
        val existsInAssets = try {
            assets.open(assetPath).close()
            true
        } catch (_: Exception) {
            false
        }
        if (!existsInAssets) {
            return
        }

        onStatus(label)
        targetFile.parentFile?.mkdirs()
        val tmpFile = File(targetFile.parentFile, "${targetFile.name}.tmp")
        if (tmpFile.exists()) {
            tmpFile.delete()
        }
        assets.open(assetPath).use { raw ->
            GZIPInputStream(raw, 64 * 1024).use { gz ->
                tmpFile.outputStream().use { out ->
                    gz.copyTo(out, bufferSize = 128 * 1024)
                }
            }
        }
        if (targetFile.exists()) {
            targetFile.delete()
        }
        if (!tmpFile.renameTo(targetFile)) {
            tmpFile.copyTo(targetFile, overwrite = true)
            tmpFile.delete()
        }
    }
}
