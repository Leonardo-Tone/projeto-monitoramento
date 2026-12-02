package com.vigia.app.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.vigia.app.BuildConfig

class SessionStore(context: Context) {
    private val prefs: SharedPreferences = run {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            context,
            "vigia_secure_session",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    var vpsUrl: String
        get() = prefs.getString(KEY_VPS_URL, null)?.trim()?.trimEnd('/')
            ?.takeIf { it.isNotEmpty() }
            ?: BuildConfig.DEFAULT_VPS_URL
        set(value) {
            prefs.edit().putString(KEY_VPS_URL, value.trim().trimEnd('/')).apply()
        }

    var sessionToken: String?
        get() = prefs.getString(KEY_SESSION_TOKEN, null)?.takeIf { it.isNotBlank() }
        set(value) {
            prefs.edit().putString(KEY_SESSION_TOKEN, value).apply()
        }

    var userEmail: String?
        get() = prefs.getString(KEY_USER_EMAIL, null)
        set(value) {
            prefs.edit().putString(KEY_USER_EMAIL, value).apply()
        }

    var userName: String?
        get() = prefs.getString(KEY_USER_NAME, null)
        set(value) {
            prefs.edit().putString(KEY_USER_NAME, value).apply()
        }

    var paired: Boolean
        get() = prefs.getBoolean(KEY_PAIRED, false)
        set(value) {
            prefs.edit().putBoolean(KEY_PAIRED, value).apply()
        }

    var fcmToken: String?
        get() = prefs.getString(KEY_FCM_TOKEN, null)?.takeIf { it.isNotBlank() }
        set(value) {
            prefs.edit().putString(KEY_FCM_TOKEN, value).apply()
        }

    fun saveAuth(exchange: AuthExchangeResponse) {
        prefs.edit()
            .putString(KEY_SESSION_TOKEN, exchange.sessionToken)
            .putString(KEY_USER_EMAIL, exchange.user.email)
            .putString(KEY_USER_NAME, exchange.user.name)
            .putBoolean(KEY_PAIRED, exchange.paired)
            .apply()
    }

    fun clearSession() {
        prefs.edit()
            .remove(KEY_SESSION_TOKEN)
            .remove(KEY_USER_EMAIL)
            .remove(KEY_USER_NAME)
            .putBoolean(KEY_PAIRED, false)
            .apply()
    }

    companion object {
        private const val KEY_VPS_URL = "vps_url"
        private const val KEY_SESSION_TOKEN = "session_token"
        private const val KEY_USER_EMAIL = "user_email"
        private const val KEY_USER_NAME = "user_name"
        private const val KEY_PAIRED = "paired"
        private const val KEY_FCM_TOKEN = "fcm_token"
    }
}
