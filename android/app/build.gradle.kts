plugins {
    id("com.android.application")
}

val releaseKeystore = rootProject.file("keystore/dsh-pocket.p12")

android {
    namespace = "com.agonieler.dshpocket"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.agonieler.dshpocket"
        minSdk = 28
        // targetSdk 28 is intentional: it keeps exec() from the app data
        // directory available, which proot needs to run the guest binaries.
        // This app is side-loaded, not distributed through Google Play.
        targetSdk = 28
        versionCode = 1
        versionName = "0.1.0"

        ndk {
            abiFilters += listOf("arm64-v8a")
        }
    }

    signingConfigs {
        create("release") {
            if (releaseKeystore.isFile) {
                storeFile = releaseKeystore
                storePassword = "dsh-pocket"
                keyAlias = "dsh-pocket"
                keyPassword = "dsh-pocket"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (releaseKeystore.isFile) {
                signingConfig = signingConfigs.getByName("release")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        // Legacy packaging extracts libproot.so to nativeLibraryDir with the
        // executable bit set, which is how the proot binary gets launched.
        jniLibs {
            useLegacyPackaging = true
        }
    }

    androidResources {
        // AAPT2 special-cases *.gz and decompresses it; use an opaque suffix
        // so the 120 MB compressed rootfs is stored byte-for-byte.
        noCompress.add("bin")
    }

    lint {
        abortOnError = false
        disable += "ExpiredTargetSdkVersion"
    }

    buildFeatures {
        buildConfig = true
    }
}

dependencies {
    implementation("org.apache.commons:commons-compress:1.26.0")
    implementation("commons-io:commons-io:2.16.1")
}
