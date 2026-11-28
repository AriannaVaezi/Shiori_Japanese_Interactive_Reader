param(
    [switch]$Release,
    [switch]$Lite,
    [switch]$SkipBuild,
    [switch]$Install
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$AndroidRoot = Join-Path $RepoRoot "android"
$PyDest = Join-Path $AndroidRoot "app\src\main\python\app"
$StaticDest = Join-Path $AndroidRoot "app\src\main\assets\static"
$DictDest = Join-Path $AndroidRoot "app\src\main\assets\dict"
$JniDest = Join-Path $AndroidRoot "app\src\main\jniLibs\arm64-v8a"
$PrebuiltLlama = Join-Path $AndroidRoot "prebuilt\arm64-v8a\libllama_server.so"

function Compress-GzipIfNeeded {
    param(
        [string]$SourcePath,
        [string]$DestGzipPath
    )
    if (-not (Test-Path $SourcePath)) {
        Write-Host "[android] Skipping missing asset: $SourcePath"
        return
    }
    $destDir = Split-Path -Parent $DestGzipPath
    New-Item -ItemType Directory -Force -Path $destDir | Out-Null

    if ((Test-Path $DestGzipPath) -and ((Get-Item $DestGzipPath).LastWriteTimeUtc -ge (Get-Item $SourcePath).LastWriteTimeUtc)) {
        Write-Host "[android] Up-to-date gzipped asset: $DestGzipPath"
        return
    }

    Write-Host "[android] Compressing $SourcePath -> $DestGzipPath ..."
    $tmpPath = "$DestGzipPath.tmp"
    if (Test-Path $tmpPath) { Remove-Item -Force $tmpPath }

    $inStream = [System.IO.File]::Open(
        $SourcePath,
        [System.IO.FileMode]::Open,
        [System.IO.FileAccess]::Read,
        [System.IO.FileShare]::ReadWrite
    )
    try {
        $outStream = [System.IO.File]::Create($tmpPath)
        try {
            $gzStream = New-Object System.IO.Compression.GzipStream($outStream, [System.IO.Compression.CompressionLevel]::Optimal)
            try {
                $inStream.CopyTo($gzStream, 131072)
            } finally {
                $gzStream.Dispose()
            }
        } finally {
            $outStream.Dispose()
        }
    } finally {
        $inStream.Dispose()
    }
    Move-Item -Force $tmpPath $DestGzipPath
}

Write-Host "[android] Syncing shared backend app/ -> $PyDest"
$PyRootDest = Join-Path $AndroidRoot "app\src\main\python"
if (Test-Path $PyRootDest) { Remove-Item -Recurse -Force $PyRootDest }
New-Item -ItemType Directory -Force -Path $PyDest | Out-Null
$AppSrc = Join-Path $RepoRoot "app"
Get-ChildItem -Path $AppSrc -Recurse -File | Where-Object {
    $_.FullName -notmatch "\\__pycache__(\\|$)" -and $_.Extension -notin @(".pyc", ".pyo")
} | ForEach-Object {
    $rel = $_.FullName.Substring($AppSrc.Length).TrimStart("\")
    $target = Join-Path $PyDest $rel
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
    Copy-Item -Force $_.FullName $target
}

$SitePackages = Join-Path $RepoRoot ".venv\Lib\site-packages"
foreach ($pkg in @("jamdict", "puchikarui", "chirptext")) {
    $pkgSrc = Join-Path $SitePackages $pkg
    if (-not (Test-Path $pkgSrc)) {
        throw "Pure-Python package '$pkg' not found in $SitePackages. Run 'uv sync' first."
    }
    $pkgDest = Join-Path $PyRootDest $pkg
    Get-ChildItem -Path $pkgSrc -Recurse -File | Where-Object {
        $_.FullName -notmatch "\\__pycache__(\\|$)" -and $_.Extension -notin @(".pyc", ".pyo")
    } | ForEach-Object {
        $rel = $_.FullName.Substring($pkgSrc.Length).TrimStart("\")
        $target = Join-Path $pkgDest $rel
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
        Copy-Item -Force $_.FullName $target
    }
}
Write-Host "[android] Synced pure-Python jamdict, puchikarui, and chirptext -> $PyRootDest"

Write-Host "[android] Syncing shared frontend static/ -> $StaticDest"
if (Test-Path $StaticDest) { Remove-Item -Recurse -Force $StaticDest }
Copy-Item -Recurse -Force (Join-Path $RepoRoot "static") $StaticDest

if (-not $Lite) {
    foreach ($stale in @("system.dic.gz", "jamdict.db.gz")) {
        $stalePath = Join-Path $DictDest $stale
        if (Test-Path $stalePath) { Remove-Item -Force $stalePath }
    }
    $sudachiSrc = Join-Path $RepoRoot ".venv\Lib\site-packages\sudachidict_core\resources\system.dic"
    $jamdictSrc = Join-Path $RepoRoot "data\jamdict.db"
    Compress-GzipIfNeeded -SourcePath $sudachiSrc -DestGzipPath (Join-Path $DictDest "system.dic.zbin")
    Compress-GzipIfNeeded -SourcePath $jamdictSrc -DestGzipPath (Join-Path $DictDest "jamdict.db.zbin")
} else {
    Write-Host "[android] -Lite specified: skipping system.dic / jamdict.db bundling"
}

if (Test-Path $PrebuiltLlama) {
    New-Item -ItemType Directory -Force -Path $JniDest | Out-Null
    Copy-Item -Force $PrebuiltLlama (Join-Path $JniDest "libllama_server.so")
    Write-Host "[android] Bundled prebuilt libllama_server.so into jniLibs/arm64-v8a"
}

if ($SkipBuild) {
    Write-Host "[android] -SkipBuild specified: asset sync complete."
    exit 0
}

$javaCmd = Get-Command java -ErrorAction SilentlyContinue
if (-not $javaCmd) {
    $adoptiumRoot = "C:\Program Files\Eclipse Adoptium"
    if (Test-Path $adoptiumRoot) {
        $jdkDir = Get-ChildItem -Directory $adoptiumRoot | Sort-Object Name -Descending | Select-Object -First 1
        if ($jdkDir -and (Test-Path (Join-Path $jdkDir.FullName "bin\java.exe"))) {
            $env:JAVA_HOME = $jdkDir.FullName
            $env:Path = (Join-Path $jdkDir.FullName "bin") + ";" + $env:Path
            $javaCmd = Get-Command java -ErrorAction SilentlyContinue
        }
    }
}
if (-not $javaCmd) {
    throw "JDK 17+ ('java') not found in PATH. Install JDK 17 (e.g. winget install EclipseAdoptium.Temurin.17.JDK) and reopen your terminal."
}

$sdkDir = $env:ANDROID_HOME
if (-not $sdkDir) { $sdkDir = $env:ANDROID_SDK_ROOT }
if (-not $sdkDir) { $sdkDir = Join-Path $env:LOCALAPPDATA "Android\Sdk" }
if (-not (Test-Path $sdkDir)) {
    throw "Android SDK not found at '$sdkDir'. Install Android SDK Command-line Tools & platform 35 (see docs/ANDROID_BUILD.md)."
}
$env:ANDROID_HOME = $sdkDir

$localProps = Join-Path $AndroidRoot "local.properties"
if (-not (Test-Path $localProps)) {
    $escapedSdk = $sdkDir.Replace("\", "\\")
    Set-Content -Path $localProps -Value "sdk.dir=$escapedSdk" -Encoding ASCII
}

$gradleTask = if ($Release) { "assembleRelease" } else { "assembleDebug" }
$gradlew = Join-Path $AndroidRoot "gradlew.bat"
$gradleExe = if (Test-Path $gradlew) { $gradlew } else { "gradle" }
if ($gradleExe -eq "gradle" -and -not (Get-Command gradle -ErrorAction SilentlyContinue)) {
    throw "Neither android\gradlew.bat nor global 'gradle' found. Open android/ once or install Gradle 8.11+."
}

$gradleArgs = @($gradleTask)
$venvPython = Join-Path $RepoRoot ".venv\Scripts\python.exe"
if (Test-Path $venvPython) {
    $gradleArgs += "-PchaquopyBuildPython=$venvPython"
}

Push-Location $AndroidRoot
try {
    & $gradleExe @gradleArgs
    if ($LASTEXITCODE -ne 0) {
        throw "Gradle build failed with exit code $LASTEXITCODE"
    }
} finally {
    Pop-Location
}

$variantDir = if ($Release) { "release" } else { "debug" }
if ($env:LOCALAPPDATA) {
    $apkDir = Join-Path $env:LOCALAPPDATA "ShioriAndroidBuild\app\outputs\apk\$variantDir"
} else {
    $apkDir = Join-Path $AndroidRoot "app\build\outputs\apk\$variantDir"
}
$apk = Get-ChildItem -Path $apkDir -Filter "*.apk" | Select-Object -First 1
if (-not $apk) {
    throw "Build succeeded but no APK found in $apkDir"
}

Write-Host "[android] Built APK: $($apk.FullName)"

if ($Install) {
    $adb = Get-Command adb -ErrorAction SilentlyContinue
    if (-not $adb) {
        $adbCandidate = Join-Path $sdkDir "platform-tools\adb.exe"
        if (Test-Path $adbCandidate) { $adb = $adbCandidate } else { throw "adb not found." }
    } else {
        $adb = $adb.Source
    }
    Write-Host "[android] Installing in-place onto connected Galaxy S25 (adb install -r)..."
    & $adb install -r $apk.FullName
    if ($LASTEXITCODE -ne 0) {
        throw "adb install -r failed with exit code $LASTEXITCODE"
    }
}
