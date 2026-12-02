package com.vigia.app.data

import android.content.Context
import okhttp3.Cache
import okhttp3.OkHttpClient
import java.io.File
import java.util.concurrent.TimeUnit

object HttpClients {
    @Volatile
    private var sharedApiClient: OkHttpClient? = null

    val sseClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(12, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.SECONDS)
            .build()
    }

    val downloadClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(180, TimeUnit.SECONDS)
            .writeTimeout(60, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()
    }

    fun apiClient(context: Context): OkHttpClient {
        return sharedApiClient ?: synchronized(this) {
            sharedApiClient ?: OkHttpClient.Builder()
                .cache(Cache(File(context.applicationContext.cacheDir, "http_cache"), 15L * 1024L * 1024L))
                .connectTimeout(12, TimeUnit.SECONDS)
                .readTimeout(20, TimeUnit.SECONDS)
                .writeTimeout(20, TimeUnit.SECONDS)
                .build()
                .also { sharedApiClient = it }
        }
    }
}
