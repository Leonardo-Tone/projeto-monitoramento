package com.vigia.app.data

import android.content.Context
import android.content.SharedPreferences
import android.util.Base64
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.vigia.app.BuildConfig
import java.security.MessageDigest
import java.security.SecureRandom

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
            .remove(KEY_OAUTH_STATE)
            .remove(KEY_OAUTH_STATE_EXPIRES)
            .putBoolean(KEY_PAIRED, false)
            .apply()
    }

    fun issueOAuthState(ttlMs: Long = 5 * 60 * 1000L): String {
        val bytes = ByteArray(24)
        SecureRandom().nextBytes(bytes)
        val state = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        prefs.edit()
            .putString(KEY_OAUTH_STATE, state)
            .putLong(KEY_OAUTH_STATE_EXPIRES, System.currentTimeMillis() + ttlMs)
            .apply()
        return state
    }

    fun consumeOAuthState(received: String?): Boolean {
        val expected = prefs.getString(KEY_OAUTH_STATE, null)
        val expiresAt = prefs.getLong(KEY_OAUTH_STATE_EXPIRES, 0L)
        prefs.edit()
            .remove(KEY_OAUTH_STATE)
            .remove(KEY_OAUTH_STATE_EXPIRES)
            .apply()
        if (received.isNullOrBlank() || expected.isNullOrBlank()) return false
        if (System.currentTimeMillis() > expiresAt) return false
        return MessageDigest.isEqual(
            expected.toByteArray(Charsets.UTF_8),
            received.toByteArray(Charsets.UTF_8),
        )
    }

    companion object {
        private const val KEY_VPS_URL = "vps_url"
        private const val KEY_SESSION_TOKEN = "session_token"
        private const val KEY_USER_EMAIL = "user_email"
        private const val KEY_USER_NAME = "user_name"
        private const val KEY_PAIRED = "paired"
        private const val KEY_FCM_TOKEN = "fcm_token"
        private const val KEY_OAUTH_STATE = "oauth_local_state"
        private const val KEY_OAUTH_STATE_EXPIRES = "oauth_local_state_expires"
    }
}
