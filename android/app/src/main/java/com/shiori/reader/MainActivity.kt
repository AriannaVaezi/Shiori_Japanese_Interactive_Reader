package com.shiori.reader

import android.annotation.SuppressLint
import android.content.ComponentName
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.graphics.Color
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.IBinder
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.view.Gravity
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import java.io.File

class MainActivity : AppCompatActivity() {
    private lateinit var rootLayout: FrameLayout
    private lateinit var loadingContainer: LinearLayout
    private lateinit var titleView: TextView
    private lateinit var statusLabel: TextView
    private lateinit var webView: WebView

    private var serverService: ShioriServerService? = null
    private var serviceBound = false
    private var loadedUrl: String? = null
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null

    private val openDocumentLauncher = registerForActivityResult(
        ActivityResultContracts.OpenMultipleDocuments(),
    ) { uris ->
        val callback = fileChooserCallback
        fileChooserCallback = null
        if (callback != null) {
            callback.onReceiveValue(if (uris.isNullOrEmpty()) null else uris.toTypedArray())
        }
    }

    private val serviceConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            val binder = service as? ShioriServerService.LocalBinder ?: return
            val boundService = binder.getService()
            serverService = boundService
            serviceBound = true
            boundService.ensureStarted()
            lifecycleScope.launch {
                boundService.state.collectLatest { state ->
                    when (state) {
                        is ShioriServerService.ServerState.Idle -> {
                            showLoading(getString(R.string.loading_default))
                        }
                        is ShioriServerService.ServerState.Loading -> {
                            showLoading(state.message)
                        }
                        is ShioriServerService.ServerState.Ready -> {
                            showWebView(state.url)
                        }
                        is ShioriServerService.ServerState.Error -> {
                            showLoading("Startup error: ${state.message}")
                        }
                    }
                }
            }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            serverService = null
            serviceBound = false
        }
    }

    inner class ShioriAndroidBridge {
        @JavascriptInterface
        fun saveTextFile(filename: String, content: String): String {
            val paths = ShioriPaths.resolve(applicationContext)
            val safeName = File(filename).name.ifBlank { "shiori_save.json" }
            val target = File(paths.userRoot, safeName)
            target.parentFile?.mkdirs()
            target.writeText(content, Charsets.UTF_8)
            runOnUiThread {
                Toast.makeText(
                    this@MainActivity,
                    "Saved $safeName to ${target.parent}",
                    Toast.LENGTH_SHORT,
                ).show()
            }
            return target.absolutePath
        }

        @JavascriptInterface
        fun getStorageInfo(): String {
            return ShioriPaths.resolve(applicationContext).userRoot.absolutePath
        }

        @JavascriptInterface
        fun saveImageBase64(filename: String, base64Data: String): String {
            val cleanB64 = base64Data.substringAfter("base64,", base64Data)
            val bytes = Base64.decode(cleanB64, Base64.DEFAULT)
            var safeName = File(filename).name.ifBlank { "shiori_screenshot.png" }
            if (!safeName.contains('.')) {
                safeName += ".png"
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, safeName)
                    put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                    put(
                        MediaStore.Images.Media.RELATIVE_PATH,
                        "${Environment.DIRECTORY_PICTURES}/Shiori",
                    )
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
                val resolver = applicationContext.contentResolver
                val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                    ?: error("Failed to create MediaStore entry for $safeName")
                try {
                    resolver.openOutputStream(uri)?.use { out ->
                        out.write(bytes)
                    } ?: error("Failed to open output stream for $safeName")
                    val done = ContentValues().apply {
                        put(MediaStore.Images.Media.IS_PENDING, 0)
                    }
                    resolver.update(uri, done, null, null)
                } catch (t: Throwable) {
                    resolver.delete(uri, null, null)
                    throw t
                }
            } else {
                @Suppress("DEPRECATION")
                val picsRoot = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES)
                val outDir = File(picsRoot, "Shiori").apply { mkdirs() }
                val target = File(outDir, safeName)
                target.writeBytes(bytes)
                MediaScannerConnection.scanFile(
                    applicationContext,
                    arrayOf(target.absolutePath),
                    arrayOf("image/png"),
                    null,
                )
            }

            runOnUiThread {
                Toast.makeText(
                    this@MainActivity,
                    "Saved screenshot to Pictures/Shiori",
                    Toast.LENGTH_SHORT,
                ).show()
            }
            return "Pictures/Shiori/$safeName"
        }

        @JavascriptInterface
        fun setThemeColor(bgHex: String, isDark: Boolean) {
            getSharedPreferences("shiori_prefs", Context.MODE_PRIVATE)
                .edit()
                .putString("theme_bg", bgHex)
                .putBoolean("theme_dark", isDark)
                .apply()
            applySystemThemeColors(bgHex, isDark)
        }
    }

    private fun applySystemThemeColors(bgHex: String, isDark: Boolean) {
        val parsedColor = try {
            Color.parseColor(bgHex)
        } catch (_: IllegalArgumentException) {
            Color.parseColor("#f8f7f4")
        }
        runOnUiThread {
            if (::rootLayout.isInitialized) {
                rootLayout.setBackgroundColor(parsedColor)
            }
            if (::webView.isInitialized) {
                webView.setBackgroundColor(parsedColor)
            }
            if (::titleView.isInitialized) {
                titleView.setTextColor(Color.parseColor(if (isDark) "#e3e6eb" else "#1f2328"))
            }
            if (::statusLabel.isInitialized) {
                statusLabel.setTextColor(Color.parseColor(if (isDark) "#98a0ad" else "#656d76"))
            }
            window.statusBarColor = parsedColor
            window.navigationBarColor = parsedColor
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            controller.isAppearanceLightStatusBars = !isDark
            controller.isAppearanceLightNavigationBars = !isDark
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val themePrefs = getSharedPreferences("shiori_prefs", Context.MODE_PRIVATE)
        val savedBg = themePrefs.getString("theme_bg", "#f8f7f4") ?: "#f8f7f4"
        val savedDark = themePrefs.getBoolean("theme_dark", false)

        rootLayout = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor(savedBg))
        }

        loadingContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(64, 64, 64, 64)
        }
        titleView = TextView(this).apply {
            text = getString(R.string.loading_title)
            textSize = 28f
            setTextColor(Color.parseColor(if (savedDark) "#e3e6eb" else "#1f2328"))
            gravity = Gravity.CENTER
        }
        val progressBar = ProgressBar(this).apply {
            isIndeterminate = true
            setPadding(0, 32, 0, 24)
        }
        statusLabel = TextView(this).apply {
            text = getString(R.string.loading_default)
            textSize = 15f
            setTextColor(Color.parseColor(if (savedDark) "#98a0ad" else "#656d76"))
            gravity = Gravity.CENTER
        }
        loadingContainer.addView(titleView)
        loadingContainer.addView(progressBar)
        loadingContainer.addView(statusLabel)

        webView = WebView(this).apply {
            visibility = View.GONE
            setBackgroundColor(Color.parseColor(savedBg))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            addJavascriptInterface(ShioriAndroidBridge(), "ShioriAndroid")
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?,
                ): Boolean {
                    return false
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onShowFileChooser(
                    webView: WebView?,
                    filePathCallback: ValueCallback<Array<Uri>>?,
                    fileChooserParams: FileChooserParams?,
                ): Boolean {
                    fileChooserCallback?.onReceiveValue(null)
                    fileChooserCallback = filePathCallback
                    openDocumentLauncher.launch(arrayOf("application/json", "*/*"))
                    return true
                }
            }
        }

        rootLayout.addView(
            webView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            ),
        )
        rootLayout.addView(
            loadingContainer,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            ),
        )
        setContentView(rootLayout)
        applySystemThemeColors(savedBg, savedDark)

        ViewCompat.setOnApplyWindowInsetsListener(rootLayout) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (webView.visibility == View.VISIBLE && webView.canGoBack()) {
                        webView.goBack()
                        return
                    }
                    if (webView.visibility == View.VISIBLE) {
                        webView.evaluateJavascript(
                            "(function(){" +
                                "var reader=document.getElementById('reader-view');" +
                                "if(reader && !reader.classList.contains('hidden')){" +
                                "  var back=document.getElementById('btn-back-library');" +
                                "  if(back){back.click();return 'handled';}" +
                                "}" +
                                "return 'exit';" +
                                "})();",
                        ) { res ->
                            if (res != "\"handled\"") {
                                moveTaskToBack(true)
                            }
                        }
                    } else {
                        moveTaskToBack(true)
                    }
                }
            },
        )

        maybePromptStorageThenStart()
    }

    private fun maybePromptStorageThenStart() {
        val prefs = getSharedPreferences("shiori_prefs", Context.MODE_PRIVATE)
        val alreadySkipped = prefs.getBoolean("skipped_storage_prompt", false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
            !Environment.isExternalStorageManager() &&
            !alreadySkipped
        ) {
            AlertDialog.Builder(this)
                .setTitle("Allow Books & Save Folder Access")
                .setMessage(
                    "Grant All Files Access so Shiori can read EPUBs, manga, GGUF models, and shiori_save.json directly inside Documents/Shiori.",
                )
                .setPositiveButton("Grant Access") { _, _ ->
                    val intent = Intent(
                        Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                        Uri.parse("package:$packageName"),
                    )
                    startActivity(intent)
                }
                .setNegativeButton("Use App Folder") { _, _ ->
                    prefs.edit().putBoolean("skipped_storage_prompt", true).apply()
                    startAndBindServerService()
                }
                .setCancelable(false)
                .show()
            return
        }
        startAndBindServerService()
    }

    override fun onResume() {
        super.onResume()
        val prefs = getSharedPreferences("shiori_prefs", Context.MODE_PRIVATE)
        val skipped = prefs.getBoolean("skipped_storage_prompt", false)
        if (!serviceBound && (ShioriPaths.hasSharedStorageAccess() || skipped)) {
            startAndBindServerService()
        }
    }

    private fun startAndBindServerService() {
        val serviceIntent = Intent(this, ShioriServerService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(serviceIntent)
        } else {
            startService(serviceIntent)
        }
        if (!serviceBound) {
            bindService(serviceIntent, serviceConnection, Context.BIND_AUTO_CREATE)
        }
    }

    private fun showLoading(message: String) {
        statusLabel.text = message
        loadingContainer.visibility = View.VISIBLE
        webView.visibility = View.GONE
    }

    private fun showWebView(url: String) {
        if (loadedUrl != url) {
            loadedUrl = url
            webView.loadUrl(url)
        }
        loadingContainer.visibility = View.GONE
        webView.visibility = View.VISIBLE
    }

    override fun onDestroy() {
        if (serviceBound) {
            unbindService(serviceConnection)
            serviceBound = false
        }
        super.onDestroy()
    }
}
