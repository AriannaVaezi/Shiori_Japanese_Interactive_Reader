package com.shiori.reader

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Binder
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import java.net.HttpURLConnection
import java.net.URL

class ShioriServerService : Service() {
    sealed class ServerState {
        data object Idle : ServerState()
        data class Loading(val message: String) : ServerState()
        data class Ready(val url: String) : ServerState()
        data class Error(val message: String) : ServerState()
    }

    inner class LocalBinder : Binder() {
        fun getService(): ShioriServerService = this@ShioriServerService
    }

    private val binder = LocalBinder()
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val _state = MutableStateFlow<ServerState>(ServerState.Idle)
    val state: StateFlow<ServerState> = _state

    @Volatile
    private var started = false

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val notification = buildNotification("Running local Japanese reader server")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        ensureStarted()
        return START_STICKY
    }

    fun ensureStarted() {
        if (started) {
            return
        }
        started = true
        serviceScope.launch {
            try {
                val paths = ShioriPaths.resolve(applicationContext)
                AssetExtractor.ensureExtracted(applicationContext, paths) { msg ->
                    _state.value = ServerState.Loading(msg)
                }

                require(paths.sudachiDicFile.isFile) {
                    "Offline Japanese tokenizer dictionary missing at ${paths.sudachiDicFile.absolutePath}"
                }
                _state.value = ServerState.Loading("Loading offline Japanese tokenizer…")
                SudachiBridge.getInstance().init(paths.sudachiDicFile)

                _state.value = ServerState.Loading("Starting Python reader backend…")
                if (!Python.isStarted()) {
                    Python.start(AndroidPlatform(applicationContext))
                }

                val py = Python.getInstance()
                val serverMod = py.getModule("app.android_server")
                val port = serverMod.callAttr(
                    "start_server",
                    paths.internalDataDir.absolutePath,
                    paths.booksDir.absolutePath,
                    paths.mangaDir.absolutePath,
                    paths.jamdictFile.absolutePath,
                    paths.saveFile.absolutePath,
                    paths.staticDir.absolutePath,
                    paths.modelsDir.absolutePath,
                    paths.llamaServerBin?.absolutePath ?: "",
                    "127.0.0.1",
                    SERVER_PORT,
                ).toInt()

                val baseUrl = "http://127.0.0.1:$port"
                waitUntilHealthy("$baseUrl/api/health")
                _state.value = ServerState.Ready("$baseUrl/")
            } catch (t: Throwable) {
                android.util.Log.e("ShioriServer", "Startup failed", t)
                started = false
                _state.value = ServerState.Error(t.message ?: t.javaClass.simpleName)
            }
        }
    }

    private suspend fun waitUntilHealthy(healthUrl: String) {
        repeat(120) {
            try {
                val conn = (URL(healthUrl).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 400
                    readTimeout = 400
                    requestMethod = "GET"
                }
                val code = conn.responseCode
                conn.disconnect()
                if (code == 200) {
                    return
                }
            } catch (_: Exception) {
                // Keep polling until Uvicorn binds and completes lifespan startup
            }
            delay(250)
        }
        error("Timed out waiting for local Shiori backend on $healthUrl")
    }

    override fun onDestroy() {
        try {
            if (Python.isStarted()) {
                Python.getInstance().getModule("app.android_server").callAttr("stop_server")
            }
        } catch (_: Exception) {
        }
        SudachiBridge.getInstance().close()
        serviceScope.cancel()
        super.onDestroy()
    }

    private fun createNotificationChannel() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Shiori Local Reader Server",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Keeps the offline Shiori library and dictionary server running"
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(text: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java)
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(getString(R.string.app_name))
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_menu_agenda)
            .setContentIntent(pendingIntent)
            .setOngoing(true)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "shiori_server"
        private const val NOTIFICATION_ID = 1042
        const val SERVER_PORT = 8765
    }
}
