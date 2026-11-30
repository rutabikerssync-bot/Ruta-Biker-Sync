package com.rutabikersync.app.feature.update

import android.content.Context
import android.content.SharedPreferences

/**
 * Estado local de avisos y actualizaciones: flags pendientes de FCM, configuración
 * cacheada, versión del banner cerrado y versionCode postergado con "Ahora no".
 */
class AppUpdatePrefs(context: Context) {

    companion object {
        const val PREFS_NAME = "rbs_app_update_prefs"
        const val KEY_CONFIG_PENDING = "config_refresh_pending"
        const val KEY_UPDATE_PENDING = "update_check_pending"
        private const val KEY_CONFIG_JSON = "cached_config_json"
        private const val KEY_BANNER_DISMISSED_VERSION = "banner_dismissed_config_version"
        private const val KEY_REJECTED_VERSION_CODE = "rejected_version_code"
    }

    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun markConfigRefreshPending() = prefs.edit().putBoolean(KEY_CONFIG_PENDING, true).apply()

    fun markUpdateCheckPending() = prefs.edit().putBoolean(KEY_UPDATE_PENDING, true).apply()

    fun isConfigRefreshPending(): Boolean = prefs.getBoolean(KEY_CONFIG_PENDING, false)

    fun isUpdateCheckPending(): Boolean = prefs.getBoolean(KEY_UPDATE_PENDING, false)

    fun consumeConfigRefreshPending(): Boolean = consume(KEY_CONFIG_PENDING)

    fun consumeUpdateCheckPending(): Boolean = consume(KEY_UPDATE_PENDING)

    private fun consume(key: String): Boolean {
        if (!prefs.getBoolean(key, false)) return false
        prefs.edit().putBoolean(key, false).apply()
        return true
    }

    fun saveCachedConfig(config: AppConfigResponse) {
        prefs.edit().putString(KEY_CONFIG_JSON, AppUpdateJson.encodeConfig(config)).apply()
    }

    fun cachedConfig(): AppConfigResponse? =
        prefs.getString(KEY_CONFIG_JSON, null)?.let { AppUpdateJson.parseConfig(it) }

    /** Configuración cacheada que todavía debe pintarse al arrancar. */
    fun visibleCachedConfig(): AppConfigResponse? {
        val config = cachedConfig() ?: return null
        return config.takeIf {
            it.values.maintenanceBanner.enabled && !isBannerDismissed(it.configVersion)
        }
    }

    fun isBannerDismissed(configVersion: Int): Boolean =
        prefs.getInt(KEY_BANNER_DISMISSED_VERSION, 0) >= configVersion

    fun dismissBanner(configVersion: Int) {
        prefs.edit().putInt(KEY_BANNER_DISMISSED_VERSION, configVersion).apply()
    }

    fun rejectedVersionCode(): Int = prefs.getInt(KEY_REJECTED_VERSION_CODE, -1)

    fun rememberRejectedVersion(versionCode: Int) {
        prefs.edit().putInt(KEY_REJECTED_VERSION_CODE, versionCode).apply()
    }

    fun registerListener(listener: SharedPreferences.OnSharedPreferenceChangeListener) =
        prefs.registerOnSharedPreferenceChangeListener(listener)

    fun unregisterListener(listener: SharedPreferences.OnSharedPreferenceChangeListener) =
        prefs.unregisterOnSharedPreferenceChangeListener(listener)
}
