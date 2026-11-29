package com.shiori.reader

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.TextRecognizer
import com.google.mlkit.vision.text.japanese.JapaneseTextRecognizerOptions
import org.json.JSONArray
import org.json.JSONObject

class MangaOcrBridge private constructor() {
    private val recognizer: TextRecognizer by lazy {
        TextRecognition.getClient(JapaneseTextRecognizerOptions.Builder().build())
    }

    private val lock = Any()

    fun recognizePageJson(imagePath: String): String {
        val bitmap = BitmapFactory.decodeFile(imagePath)
            ?: error("Could not decode manga page image: $imagePath")
        try {
            val imgW = bitmap.width
            val imgH = bitmap.height
            val visionText = synchronized(lock) {
                Tasks.await(recognizer.process(InputImage.fromBitmap(bitmap, 0)))
            }

            val blocksArr = JSONArray()
            for (block in visionText.textBlocks) {
                val rect = block.boundingBox ?: continue
                val vertical = rect.height() > rect.width() * 1.15
                val sortedLines = if (vertical) {
                    block.lines.sortedByDescending { it.boundingBox?.centerX() ?: 0 }
                } else {
                    block.lines.sortedBy { it.boundingBox?.top ?: 0 }
                }
                val linesArr = JSONArray()
                for (ln in sortedLines) {
                    val t = ln.text.trim()
                    if (t.isNotEmpty()) {
                        linesArr.put(t)
                    }
                }
                if (linesArr.length() == 0) {
                    val fallback = block.text.replace("\n", "").trim()
                    if (fallback.isNotEmpty()) {
                        linesArr.put(fallback)
                    }
                }
                if (linesArr.length() == 0) continue

                val boxArr = JSONArray()
                    .put(rect.left.coerceIn(0, imgW))
                    .put(rect.top.coerceIn(0, imgH))
                    .put(rect.right.coerceIn(0, imgW))
                    .put(rect.bottom.coerceIn(0, imgH))

                blocksArr.put(
                    JSONObject()
                        .put("box", boxArr)
                        .put("vertical", vertical)
                        .put("lines", linesArr),
                )
            }

            return JSONObject()
                .put("img_width", imgW)
                .put("img_height", imgH)
                .put("blocks", blocksArr)
                .toString()
        } finally {
            bitmap.recycle()
        }
    }

    fun recognizeCropText(imagePath: String): String {
        val rawBitmap = BitmapFactory.decodeFile(imagePath)
            ?: error("Could not decode manga crop image: $imagePath")
        var paddedBitmap: Bitmap? = null
        try {
            val processBitmap = if (rawBitmap.width < 120 || rawBitmap.height < 120) {
                val pad = 16
                val out = Bitmap.createBitmap(
                    rawBitmap.width + pad * 2,
                    rawBitmap.height + pad * 2,
                    Bitmap.Config.ARGB_8888,
                )
                val canvas = Canvas(out)
                canvas.drawColor(Color.WHITE)
                canvas.drawBitmap(rawBitmap, pad.toFloat(), pad.toFloat(), null)
                paddedBitmap = out
                out
            } else {
                rawBitmap
            }

            val visionText = synchronized(lock) {
                Tasks.await(recognizer.process(InputImage.fromBitmap(processBitmap, 0)))
            }
            val blocks = visionText.textBlocks
            if (blocks.isEmpty()) {
                return visionText.text.replace("\n", "").trim()
            }

            val sortedBlocks = blocks.sortedWith { a, b ->
                val ra = a.boundingBox
                val rb = b.boundingBox
                if (ra == null || rb == null) {
                    0
                } else {
                    val va = ra.height() > ra.width() * 1.15
                    val vb = rb.height() > rb.width() * 1.15
                    if (va && vb) {
                        rb.centerX().compareTo(ra.centerX())
                    } else {
                        ra.top.compareTo(rb.top)
                    }
                }
            }

            val outText = StringBuilder()
            for (blk in sortedBlocks) {
                val rect = blk.boundingBox
                val vertical = rect != null && rect.height() > rect.width() * 1.15
                val sortedLines = if (vertical) {
                    blk.lines.sortedByDescending { it.boundingBox?.centerX() ?: 0 }
                } else {
                    blk.lines.sortedBy { it.boundingBox?.top ?: 0 }
                }
                for (ln in sortedLines) {
                    outText.append(ln.text.trim())
                }
            }
            return outText.toString().trim()
        } finally {
            paddedBitmap?.recycle()
            rawBitmap.recycle()
        }
    }

    companion object {
        private val INSTANCE = MangaOcrBridge()

        @JvmStatic
        fun getInstance(): MangaOcrBridge = INSTANCE
    }
}
