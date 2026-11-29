# Keep Java/Kotlin classes invoked from Chaquopy Python or WebView JS
-keep class com.shiori.reader.SudachiBridge { *; }
-keep class com.shiori.reader.SudachiToken { *; }
-keep class com.shiori.reader.MangaOcrBridge { *; }
-keep class com.worksap.nlp.sudachi.** { *; }
-keep class com.google.mlkit.** { *; }
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
