import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.chaquo.python")
}

val keystoreProperties = Properties()
val keystorePropertiesFile = rootProject.file("keystore.properties")
if (keystorePropertiesFile.isFile) {
    keystorePropertiesFile.inputStream().use { keystoreProperties.load(it) }
}

android {
    namespace = "com.shiori.reader"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.shiori.reader"
        minSdk = 28
        targetSdk = 35
        versionCode = 7
        versionName = "0.2.1"

        ndk {
            abiFilters += listOf("arm64-v8a")
        }
    }

    signingConfigs {
        if (keystorePropertiesFile.isFile) {
            create("release") {
                val storePath = keystoreProperties.getProperty("storeFile")?.trim().orEmpty()
                if (storePath.isNotEmpty()) {
                    storeFile = rootProject.file(storePath)
                }
                storePassword = keystoreProperties.getProperty("storePassword")
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            signingConfig = if (keystorePropertiesFile.isFile) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    androidResources {
        noCompress += listOf("zbin", "dic", "db")
    }

    packaging {
        jniLibs {
            // Keep libllama_server.so extracted to nativeLibraryDir with +x permissions (W^X safe on Android 10+)
            useLegacyPackaging = true
        }
        resources {
            excludes += listOf("META-INF/INDEX.LIST", "META-INF/*.SF", "META-INF/*.DSA", "META-INF/*.RSA")
        }
    }

    buildFeatures {
        buildConfig = true
    }
}

chaquopy {
    defaultConfig {
        version = "3.12"
        val customBuildPython = providers.gradleProperty("chaquopyBuildPython").orNull
        if (!customBuildPython.isNullOrBlank()) {
            buildPython(customBuildPython)
        }
        pip {
            // Pin pure-Python Pydantic v1 so Chaquopy does not require Rust pydantic-core cross-compilation
            install("pydantic==1.10.21")
            install("fastapi==0.115.6")
            install("uvicorn==0.34.0")
            install("httpx==0.28.1")
            install("beautifulsoup4==4.12.3")
            install("lxml")
            install("pillow")
            install("python-multipart==0.0.20")
        }
    }
}

dependencies {
    implementation("com.worksap.nlp:sudachi:0.8.2")
    implementation("com.google.mlkit:text-recognition-japanese:16.0.1")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}
