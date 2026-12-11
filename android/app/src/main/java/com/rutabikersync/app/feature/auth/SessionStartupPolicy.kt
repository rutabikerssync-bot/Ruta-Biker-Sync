package com.rutabikersync.app.feature.auth

internal enum class StartupSessionAction {
    PROCEED_ONLINE,
    PROCEED_OFFLINE_KEEP_SESSION,
    LOGOUT
}

/**
 * Politica de arranque de sesion:
 * - Si hay accessToken en memoria o silentReauth tuvo exito -> operar online.
 * - Si silentReauth fallo por red/timeout/5xx pero refreshToken sigue intacto ->
 *   mantener sesion local en modo offline (nunca logout destructivo).
 * - Solo cerrar sesion cuando no existe refreshToken (o 401/403 ya lo limpio via onSessionExpired).
 */
internal fun resolveStartupSessionAction(
    hasAccessToken: Boolean,
    silentReauthSucceeded: Boolean,
    hasRefreshTokenAfterAttempt: Boolean
): StartupSessionAction = when {
    hasAccessToken || silentReauthSucceeded -> StartupSessionAction.PROCEED_ONLINE
    hasRefreshTokenAfterAttempt -> StartupSessionAction.PROCEED_OFFLINE_KEEP_SESSION
    else -> StartupSessionAction.LOGOUT
}
