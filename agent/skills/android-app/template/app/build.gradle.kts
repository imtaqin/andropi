plugins {
    id("com.android.application")
}

android {
    namespace = "com.example.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.example.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
    }

    // One key for every build, kept in the repo (the workflow creates it on the first run), so new builds
    // install over old ones. Fine for sideloading; use your own upload key for Google Play.
    signingConfigs {
        create("app") {
            storeFile = file("app.keystore")
            storePassword = "android"
            keyAlias = "app"
            keyPassword = "android"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (file("app.keystore").exists()) signingConfig = signingConfigs.getByName("app")
        }
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
}
