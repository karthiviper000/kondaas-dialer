plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// The switch's internet address, built into the app: gradle.properties, or -PswitchUrl=... on the command line.
val switchUrl = (project.findProperty("switchUrl") as String? ?: "").trim().trimEnd('/')
require(Regex("https?://[A-Za-z0-9.:-]+").matches(switchUrl)) { "Set switchUrl in gradle.properties, like https://kondaas-dialer.example.ts.net" }

android {
    buildFeatures { buildConfig = true }
    namespace = "com.kondaas.dialer"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.kondaas.dialer"
        minSdk = 26
        targetSdk = 35
        versionCode = 14
        versionName = "4.0"
        buildConfigField("String", "SWITCH_URL", "\"$switchUrl\"")
        // Unencrypted http only for tests; the real address is https.
        manifestPlaceholders["cleartext"] = switchUrl.startsWith("http://").toString()
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // For a release build: Build > Generate Signed App Bundle / APK in Android Studio.
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
}
