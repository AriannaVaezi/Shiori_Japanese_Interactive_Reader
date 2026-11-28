# Building & Updating Shiori on Samsung Galaxy S25 (`arm64-v8a`)

Shiori shares **one codebase** (`app/` + `static/`) between PC (`uv run python run.py`) and Android (`com.shiori.reader`).

## 1. One-Time Windows Toolchain Setup

1. **Install JDK 17**:
   ```powershell
   winget install --id EclipseAdoptium.Temurin.17.JDK --exact
   ```
2. **Install Android CLI + SDK Platform 35 + Build Tools**:
   ```powershell
   sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0"
   ```
   Ensure `ANDROID_HOME` points to `%LOCALAPPDATA%\Android\Sdk` (the build script also auto-detects this default path).
3. **Create a persistent signing keystore** *(important for in-place updates without losing app data)*:
   ```powershell
   keytool -genkeypair -v -keystore android\shiori-release.jks -alias shiori -keyalg RSA -keysize 2048 -validity 10000
   ```
   Then create `android\keystore.properties` (gitignored):
   ```properties
   storeFile=shiori-release.jks
   storePassword=YOUR_STORE_PASSWORD
   keyAlias=shiori
   keyPassword=YOUR_KEY_PASSWORD
   ```

## 2. Build & Install APK

```powershell
# Full offline APK (bundles app/, static/, Sudachi system.dic.gz, and jamdict.db.gz)
powershell -ExecutionPolicy Bypass -File .\scripts\build_android.ps1

# Build signed release APK and install/update in-place over USB ADB
powershell -ExecutionPolicy Bypass -File .\scripts\build_android.ps1 -Release -Install
```

When upgrading an existing install with the same keystore and `adb install -r`, your SQLite database, progress, notes, and extracted dictionaries remain intact while updated `static/` UI assets automatically refresh on next launch.

## 3. Phone Folder Layout (`/sdcard/Documents/Shiori`)

Grant **All Files Access** on first launch so Shiori reads directly from:

- `Documents/Shiori/books/` — EPUB novels
- `Documents/Shiori/manga/` — Manga folders (`page_001.jpg`, etc.)
- `Documents/Shiori/models/` — Optional local `.gguf` model for offline `llama.cpp`
- `Documents/Shiori/shiori_save.json` — Portable save file synced across PC and Galaxy S25

## 4. Optional: On-Device `llama.cpp` Binary (`arm64-v8a`)

Install Android NDK + CMake, compile `llama-server` for `arm64-v8a`, and rebuild the APK:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build_llama_android.ps1
powershell -ExecutionPolicy Bypass -File .\scripts\build_android.ps1 -Release -Install
```
