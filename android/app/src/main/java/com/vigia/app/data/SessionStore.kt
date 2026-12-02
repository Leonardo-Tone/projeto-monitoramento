package com.vigia.app.data

import android.content.Context
import android.content.SharedPreferences
import android.util.Base64
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.vigia.app.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Armazenamento criptografado com cache em memória (@Volatile) para evitar
 * bloqueio de IPC do Android Keystore na Main Thread durante recomposições.
 */
class SessionStore private constructor(private val appContext: Context) {
    private val prefs: SharedPreferences by lazy {
        val masterKey = MasterKey.Builder(appContext)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        EncryptedSharedPreferences.create(
            appContext,
            "vigia_secure_session",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    @Volatile
    private var initialized = false

    @Volatile
    private var cachedVpsUrl: String = BuildConfig.DEFAULT_VPS_URL

    @Volatile
    private var cachedSessionToken: String? = null

    @Volatile
    private var cachedUserEmail: String? = null

    @Volatile
    private var cachedUserName: String? = null

    @Volatile
    private var cachedPaired: Boolean = false

    @Volatile
    private var cachedFcmToken: String? = null

    suspend fun ensureLoaded() = withContext(Dispatchers.IO) {
        loadBlockingIfNeeded()
    }

    @Synchronized
    private fun loadBlockingIfNeeded() {
        if (initialized) return
        cachedVpsUrl = prefs.getString(KEY_VPS_URL, null)?.trim()?.trimEnd('/')
            ?.takeIf { it.isNotEmpty() }
            ?: BuildConfig.DEFAULT_VPS_URL
        cachedSessionToken = prefs.getString(KEY_SESSION_TOKEN, null)?.takeIf { it.isNotBlank() }
        cachedUserEmail = prefs.getString(KEY_USER_EMAIL, null)
        cachedUserName = prefs.getString(KEY_USER_NAME, null)
        cachedPaired = prefs.getBoolean(KEY_PAIRED, false)
        cachedFcmToken = prefs.getString(KEY_FCM_TOKEN, null)?.takeIf { it.isNotBlank() }
        initialized = true
    }

    var vpsUrl: String
        get() {
            if (!initialized) return cachedVpsUrl
            return cachedVpsUrl
        }
        set(value) {
            val cleaned = value.trim().trimEnd('/')
            cachedVpsUrl = cleaned
            prefs.edit().putString(KEY_VPS_URL, cleaned).apply()
        }

    var sessionToken: String?
        get() {
            loadBlockingIfNeeded()
            return cachedSessionToken
        }
        set(value) {
            cachedSessionToken = value?.takeIf { it.isNotBlank() }
            prefs.edit().putString(KEY_SESSION_TOKEN, cachedSessionToken).apply()
        }

    var userEmail: String?
        get() = cachedUserEmail
        set(value) {
            cachedUserEmail = value
            prefs.edit().putString(KEY_USER_EMAIL, value).apply()
        }

    var userName: String?
        get() = cachedUserName
        set(value) {
            cachedUserName = value
            prefs.edit().putString(KEY_USER_NAME, value).apply()
        }

    var paired: Boolean
        get() = cachedPaired
        set(value) {
            cachedPaired = value
            prefs.edit().putBoolean(KEY_PAIRED, value).apply()
        }

    var fcmToken: String?
        get() {
            loadBlockingIfNeeded()
            return cachedFcmToken
        }
        set(value) {
            cachedFcmToken = value?.takeIf { it.isNotBlank() }
            prefs.edit().putString(KEY_FCM_TOKEN, cachedFcmToken).apply()
        }

    fun saveAuth(exchange: AuthExchangeResponse) {
        cachedSessionToken = exchange.sessionToken
        cachedUserEmail = exchange.user.email
        cachedUserName = exchange.user.name
        cachedPaired = exchange.paired
        prefs.edit()
            .putString(KEY_SESSION_TOKEN, exchange.sessionToken)
            .putString(KEY_USER_EMAIL, exchange.user.email)
            .putString(KEY_USER_NAME, exchange.user.name)
            .putBoolean(KEY_PAIRED, exchange.paired)
            .apply()
    }

    fun clearSession() {
        cachedSessionToken = null
        cachedUserEmail = null
        cachedUserName = null
        cachedPaired = false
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
        loadBlockingIfNeeded()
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
        loadBlockingIfNeeded()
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
        @Volatile
        private var instance: SessionStore? = null

        fun getInstance(context: Context): SessionStore {
            return instance ?: synchronized(this) {
                instance ?: SessionStore(context.applicationContext).also { instance = it }
            }
        }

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
