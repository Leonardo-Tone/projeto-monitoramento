plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

// Aplica o plugin Google Services apenas quando google-services.json estiver presente em android/app/
if (file("google-services.json").exists()) {
    apply(plugin = "com.google.gms.google-services")
}

val defaultVpsUrl = (project.findProperty("VIGIA_DEFAULT_VPS_URL") as String?)
    ?.trim()
    ?.trimEnd('/')
    ?: "https://seu-notebook.sua-tailnet.ts.net"

android {
    namespace = "com.vigia.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.vigia.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 4
        versionName = "0.2.2"

        buildConfigField("String", "DEFAULT_VPS_URL", "\"$defaultVpsUrl\"")
    }

    buildTypes {
        release {
            // Otimização R8 ativa + assinado com chave debug para instalar direto do Android Studio
            // em Build Variants -> release com performance máxima de 120Hz do Jetpack Compose
            isMinifyEnabled = true
            isShrinkResources = true
            signingConfig = signingConfigs.getByName("debug")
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

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.ui)
    implementation(libs.androidx.ui.graphics)
    implementation(libs.androidx.ui.tooling.preview)
    implementation(libs.androidx.material3)
    implementation(libs.androidx.material.icons.extended)
    implementation(libs.androidx.navigation.compose)
    implementation(libs.androidx.security.crypto)
    implementation(libs.androidx.browser)

    implementation(libs.okhttp)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)

    implementation(libs.camerax.core)
    implementation(libs.camerax.camera2)
    implementation(libs.camerax.lifecycle)
    implementation(libs.camerax.view)
    implementation(libs.mlkit.barcode)

    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)

    testImplementation("junit:junit:4.13.2")
}
