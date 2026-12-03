package com.rutabikersync.app.feature.auth

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive

/**
 * Instantánea del perfil enriquecido devuelta por `GET /v1/users/me`.
 * No incluye contacto de emergencia ni grupo sanguíneo: esos datos viven solo
 * en el dispositivo (decisión de privacidad del proyecto).
 */
data class RemoteProfileSnapshot(
    val displayName: String? = null,
    val mapColor: String? = null,
    val bikeModel: String? = null,
    val photoBase64: String? = null,
    val photoUrl: String? = null,
    val motorcycleBrand: String? = null,
    val motorcycleModel: String? = null,
    val motorcycleDisplacement: Int? = null,
    val motorcycleYear: Int? = null,
    val motorcycleColor: String? = null,
    val motorcycleSerial: String? = null,
    val motorcyclePhotoBase64: String? = null,
    val motorcyclePhotoUrl: String? = null
)

/**
 * Hidratación conservadora del perfil local desde el backend.
 *
 * Regla de oro: **solo rellena campos locales vacíos**. Una edición local (incluida
 * la que el usuario acaba de hacer sin conexión) nunca se pisa con datos remotos.
 */
object ProfileHydration {

    fun parse(body: JsonObject?): RemoteProfileSnapshot? {
        if (body == null) return null
        fun text(key: String): String? = runCatching {
            body[key]?.jsonPrimitive?.contentOrNull
        }.getOrNull()?.takeIf { it.isNotBlank() }
        fun integer(key: String): Int? = runCatching {
            body[key]?.jsonPrimitive?.intOrNull
        }.getOrNull()

        val id = text("id")
        val email = text("email")
        if (id == null && email == null) return null

        return RemoteProfileSnapshot(
            displayName = text("displayName"),
            mapColor = text("mapColor"),
            bikeModel = text("bikeModel"),
            photoBase64 = text("photoBase64"),
            photoUrl = text("photoUrl"),
            motorcycleBrand = text("motorcycleBrand"),
            motorcycleModel = text("motorcycleModel"),
            motorcycleDisplacement = integer("motorcycleDisplacement"),
            motorcycleYear = integer("motorcycleYear"),
            motorcycleColor = text("motorcycleColor"),
            motorcycleSerial = text("motorcycleSerial"),
            motorcyclePhotoBase64 = text("motorcyclePhotoBase64"),
            motorcyclePhotoUrl = text("motorcyclePhotoUrl")
        )
    }

    fun merge(local: UserProfile, remote: RemoteProfileSnapshot): UserProfile {
        fun pickText(localValue: String, remoteValue: String?): String =
            if (localValue.isBlank() && !remoteValue.isNullOrBlank()) remoteValue else localValue

        fun pickNullable(localValue: String?, remoteValue: String?): String? =
            if (localValue.isNullOrBlank() && !remoteValue.isNullOrBlank()) remoteValue else localValue

        fun pickInt(localValue: Int, remoteValue: Int?): Int =
            if (localValue <= 0 && remoteValue != null && remoteValue > 0) remoteValue else localValue

        return local.copy(
            aliasBiker = pickText(local.aliasBiker, remote.displayName),
            motorcycleModel = pickText(
                local.motorcycleModel,
                remote.motorcycleModel ?: remote.bikeModel
            ),
            // El color de pin es una elección local: nunca se reemplaza por el remoto.
            pinColorHex = local.pinColorHex,
            photoBase64 = pickNullable(local.photoBase64, remote.photoBase64),
            photoUrl = pickNullable(local.photoUrl, remote.photoUrl),
            motorcycleBrand = pickText(local.motorcycleBrand, remote.motorcycleBrand),
            motorcycleDisplacement = pickInt(local.motorcycleDisplacement, remote.motorcycleDisplacement),
            motorcycleYear = pickInt(local.motorcycleYear, remote.motorcycleYear),
            motorcycleColor = pickText(local.motorcycleColor, remote.motorcycleColor),
            motorcycleSerial = pickText(local.motorcycleSerial, remote.motorcycleSerial),
            motorcyclePhotoBase64 = pickNullable(local.motorcyclePhotoBase64, remote.motorcyclePhotoBase64),
            motorcyclePhotoUrl = pickNullable(local.motorcyclePhotoUrl, remote.motorcyclePhotoUrl)
        )
    }
}
