# Regras ProGuard / R8 para Vigia Android (Kotlinx Serialization + OkHttp + Firebase)
-keepattributes *Annotation*, InnerClasses, Signature, RuntimeVisibleAnnotations
-dontnote kotlinx.serialization.AnnotationsKt

# Preserva serializadores gerados pelo kotlinx.serialization
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class com.vigia.app.**$$serializer { *; }
-keepclassmembers class com.vigia.app.** {
    *** Companion;
}
-keepclasseswithmembers class com.vigia.app.** {
    kotlinx.serialization.KSerializer serializer(...);
}

# OkHttp / Okio
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn javax.annotation.**
-dontwarn org.conscrypt.**
