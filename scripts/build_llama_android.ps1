param(
    [string]$LlamaCppRepo = "",
    [string]$NdkPath = ""
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$AndroidRoot = Join-Path $RepoRoot "android"
$OutBin = Join-Path $AndroidRoot "prebuilt\arm64-v8a\libllama_server.so"

if (-not $NdkPath) {
    $sdkDir = $env:ANDROID_HOME
    if (-not $sdkDir) { $sdkDir = $env:ANDROID_SDK_ROOT }
    if (-not $sdkDir) { $sdkDir = Join-Path $env:LOCALAPPDATA "Android\Sdk" }
    $ndkBase = Join-Path $sdkDir "ndk"
    if (Test-Path $ndkBase) {
        $latest = Get-ChildItem -Directory $ndkBase | Sort-Object Name -Descending | Select-Object -First 1
        if ($latest) { $NdkPath = $latest.FullName }
    }
}
if (-not $NdkPath -or -not (Test-Path $NdkPath)) {
    throw "Android NDK not found. Install NDK via Android SDK Manager (e.g. 'android sdk install ndk cmake') or pass -NdkPath."
}

$sdkRoot = $env:ANDROID_HOME
if (-not $sdkRoot) { $sdkRoot = $env:ANDROID_SDK_ROOT }
if (-not $sdkRoot) { $sdkRoot = Join-Path $env:LOCALAPPDATA "Android\Sdk" }
$sdkCmakeDir = Join-Path $sdkRoot "cmake"
if (Test-Path $sdkCmakeDir) {
    $latestCmake = Get-ChildItem -Directory $sdkCmakeDir | Sort-Object Name -Descending | Select-Object -First 1
    if ($latestCmake -and (Test-Path (Join-Path $latestCmake.FullName "bin\cmake.exe"))) {
        $env:Path = (Join-Path $latestCmake.FullName "bin") + ";" + $env:Path
    }
}
if (-not (Get-Command cmake -ErrorAction SilentlyContinue)) {
    throw "cmake.exe not found in PATH or '$sdkCmakeDir'. Run 'android sdk install cmake'."
}

$WorkRoot = if ($env:LOCALAPPDATA) {
    Join-Path $env:LOCALAPPDATA "ShioriAndroidBuild\llama-cpp"
} else {
    Join-Path $AndroidRoot "build"
}
if (-not $LlamaCppRepo) {
    $LlamaCppRepo = Join-Path $WorkRoot "llama.cpp-src"
}
if (-not (Test-Path $LlamaCppRepo)) {
    Write-Host "[llama-android] Cloning llama.cpp into $LlamaCppRepo ..."
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $LlamaCppRepo) | Out-Null
    git clone --depth 1 https://github.com/ggml-org/llama.cpp.git $LlamaCppRepo
    if ($LASTEXITCODE -ne 0) { throw "Failed to clone llama.cpp" }
}

$BuildDir = Join-Path $WorkRoot "llama-android-arm64"
$CacheFile = Join-Path $BuildDir "CMakeCache.txt"
if (Test-Path $CacheFile) {
    Remove-Item -Force $CacheFile
}
$ToolchainFile = Join-Path $NdkPath "build\cmake\android.toolchain.cmake"

$cmakeArgs = @(
    "-S", $LlamaCppRepo,
    "-B", $BuildDir,
    "-DCMAKE_TOOLCHAIN_FILE=$ToolchainFile",
    "-DANDROID_ABI=arm64-v8a",
    "-DANDROID_PLATFORM=android-28",
    "-DCMAKE_BUILD_TYPE=Release",
    "-DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16+i8mm",
    "-DBUILD_SHARED_LIBS=OFF",
    "-DLLAMA_BUILD_SERVER=ON",
    "-DLLAMA_BUILD_TESTS=OFF",
    "-DLLAMA_BUILD_EXAMPLES=OFF",
    "-DLLAMA_CURL=OFF",
    "-DGGML_OPENMP=OFF",
    "-DGGML_LLAMAFILE=OFF"
)

if (Get-Command ninja -ErrorAction SilentlyContinue) {
    $cmakeArgs = @("-G", "Ninja") + $cmakeArgs
}

Write-Host "[llama-android] Configuring CMake for arm64-v8a..."
& cmake @cmakeArgs
if ($LASTEXITCODE -ne 0) { throw "CMake configure failed" }

Write-Host "[llama-android] Building llama-server..."
& cmake --build $BuildDir --target llama-server --config Release --parallel
if ($LASTEXITCODE -ne 0) { throw "CMake build failed" }

$built = Get-ChildItem -Path $BuildDir -Recurse -File -Filter "llama-server" | Select-Object -First 1
if (-not $built) {
    throw "Could not find compiled llama-server binary under $BuildDir"
}

New-Item -ItemType Directory -Force -Path (Split-Path -Parent $OutBin) | Out-Null
Copy-Item -Force $built.FullName $OutBin
Write-Host "[llama-android] Ready: $OutBin (next run of scripts/build_android.ps1 will bundle it)"
