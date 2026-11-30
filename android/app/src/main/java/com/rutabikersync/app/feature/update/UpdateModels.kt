package com.rutabikersync.app.feature.update

import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

/**
 * Contrato público de configuración y actualizaciones (GET /v1/app/config,
 * GET /v1/app/update y GET /v1/app/version). Campos con valor por defecto para
 * que un backend anterior o una respuesta incompleta nunca fuerce un prompt.
 */
@Serializable
data class MaintenanceBanner(
    val enabled: Boolean = false,
    val title: String = "Mantenimiento",
    val message: String = ""
)

@Serializable
data class AppConfigValues(
    val maintenanceBanner: MaintenanceBanner = MaintenanceBanner()
)

@Serializable
data class AppConfigResponse(
    val configVersion: Int = 0,
    val values: AppConfigValues = AppConfigValues()
)

@Serializable
data class AppUpdateResponse(
    val available: Boolean = false,
    val versionCode: Int = 1,
    val versionName: String = "0.1.0",
    val apkUrl: String = "",
    val sha256: String = "",
    val releaseNotes: String = "",
    val mandatory: Boolean = false
)

/** `/v1/app/version` conserva sus campos históricos y agrega los nuevos de forma aditiva. */
@Serializable
data class AppVersionInfo(
    val minVersionCode: Int = 1,
    val forceUpdate: Boolean = false,
    val updateUrl: String = "",
    val releaseNotes: String = "",
    val configVersion: Int = 0,
    val update: AppUpdateResponse = AppUpdateResponse()
)

/** Parseo tolerante: `ignoreUnknownKeys` evita romper el contrato si el backend agrega campos. */
object AppUpdateJson {
    private val json = Json { ignoreUnknownKeys = true }

    fun parseConfig(text: String): AppConfigResponse =
        runCatching { json.decodeFromString<AppConfigResponse>(text) }
            .getOrDefault(AppConfigResponse())

    fun decodeConfig(body: JsonObject): AppConfigResponse = parseConfig(body.toString())

    fun parseUpdate(text: String): AppUpdateResponse =
        runCatching { json.decodeFromString<AppUpdateResponse>(text) }
            .getOrDefault(AppUpdateResponse())

    fun decodeUpdate(body: JsonObject): AppUpdateResponse = parseUpdate(body.toString())

    fun parseVersion(text: String): AppVersionInfo =
        runCatching { json.decodeFromString<AppVersionInfo>(text) }
            .getOrDefault(AppVersionInfo())

    fun decodeVersion(body: JsonObject): AppVersionInfo = parseVersion(body.toString())

    fun encodeConfig(config: AppConfigResponse): String = json.encodeToString<AppConfigResponse>(config)
}

/** Decisión de prompt: sin release publicada, sin versión nueva o ya rechazada no se muestra. */
object UpdatePromptPolicy {
    private const val SHA256_HEX = "[0-9a-fA-F]{64}"

    fun hasPublishedRelease(update: AppUpdateResponse): Boolean =
        update.available &&
            update.apkUrl.isNotBlank() &&
            SHA256_HEX.toRegex().matches(update.sha256.trim())

    fun shouldPrompt(
        currentVersionCode: Int,
        update: AppUpdateResponse,
        rejectedVersionCode: Int = -1
    ): Boolean {
        if (!hasPublishedRelease(update)) return false
        if (update.versionCode <= currentVersionCode) return false
        // La obligatoria se puede volver a mostrar aunque el usuario la haya postergado antes.
        return update.mandatory || update.versionCode != rejectedVersionCode
    }
}

/** Resuelve `apkUrl` contra el origen configurado; nunca acepta hosts ni rutas inventadas. */
object AppUpdateUrls {
    fun resolve(baseUrl: String, apkUrl: String): String? {
        val base = baseUrl.trim().trimEnd('/')
        val path = apkUrl.trim()
        if (base.isBlank() || !path.startsWith("/downloads/")) return null
        if (path.startsWith("//")) return null
        if (path.any { it.isWhitespace() || it == '?' || it == '#' } || path.contains("..")) return null
        return base + path
    }
}
