package com.rutabikersync.app.core.clubroutes

import androidx.room.Entity
import androidx.room.PrimaryKey

/**
 * Espejo local de `/v1/routes/{routeId}/roster` (solo campos devueltos por el backend).
 *
 * `displayName` y `clubRole` son anulables a propósito: si el backend no los
 * envía, la caché NO inventa un nombre ni un cargo. El fallback de UI se aplica
 * al pintar, nunca al persistir.
 */
@Entity(tableName = "ride_roster_cache", primaryKeys = ["routeId", "userId"])
data class RideRosterCacheEntity(
    val routeId: String,
    val userId: String,
    val displayName: String? = null,
    val clubRole: String? = null,
    val isLeader: Boolean = false,
    val status: String,
    val onSiteAt: String? = null,
    val homeAt: String? = null,
    val respondedAt: String? = null,
    val fetchedAt: Long = System.currentTimeMillis()
)

/** Timestamps de fase del roster, hoy descartados al hidratar el caché. */
@Entity(tableName = "ride_route_state_cache")
data class RideRouteStateEntity(
    @PrimaryKey val routeId: String,
    val startsAt: String? = null,
    val outboundStartedAt: String? = null,
    val destinationReachedAt: String? = null,
    val returnStartedAt: String? = null,
    val completedAt: String? = null,
    val fetchedAt: Long = System.currentTimeMillis()
)
