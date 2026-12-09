package com.rutabikersync.app.core.clubroutes

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction

/** DAO de la caché de rutas y asistencia. */
@Dao
interface ClubRouteDao {

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertRoutes(routes: List<ClubRouteEntity>)

    @Query(
        "SELECT * FROM club_routes_cache WHERE groupId = :groupId " +
            "ORDER BY (startsAt IS NULL), startsAt ASC, createdAt DESC"
    )
    suspend fun getRoutes(groupId: String): List<ClubRouteEntity>

    @Query("SELECT * FROM club_routes_cache WHERE id = :routeId LIMIT 1")
    suspend fun getRouteById(routeId: String): ClubRouteEntity?

    /**
     * Elimina del caché las rutas que el backend ya no publica. Sin esta
     * reconciliación, una ruta borrada en el servidor sigue pareciendo la
     * "próxima" en el móvil y su roster no carga (no existe en el backend).
     */
    @Query("DELETE FROM club_routes_cache WHERE groupId = :groupId AND id NOT IN (:keepIds)")
    suspend fun deleteStaleRoutes(groupId: String, keepIds: List<String>)

    @Query("DELETE FROM club_routes_cache WHERE groupId = :groupId")
    suspend fun deleteAllRoutesForGroup(groupId: String)

    @Transaction
    suspend fun replaceGroupRoutes(groupId: String, fresh: List<ClubRouteEntity>) {
        if (fresh.isEmpty()) {
            deleteAllRoutesForGroup(groupId)
        } else {
            deleteStaleRoutes(groupId, fresh.map { it.id })
            upsertRoutes(fresh)
        }
    }

    @Query("DELETE FROM club_route_rsvps_cache WHERE routeId = :routeId")
    suspend fun deleteRsvpsForRoute(routeId: String)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertRsvps(rsvps: List<RsvpEntity>)

    @Query("SELECT * FROM club_route_rsvps_cache WHERE routeId = :routeId ORDER BY respondedAt, userId")
    suspend fun getRsvps(routeId: String): List<RsvpEntity>

    @Query("SELECT * FROM club_route_rsvps_cache WHERE routeId IN (:routeIds) ORDER BY respondedAt, userId")
    suspend fun getRsvpsForRoutes(routeIds: List<String>): List<RsvpEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertSummary(summary: RsvpSummaryEntity)

    @Query("SELECT * FROM club_route_rsvp_summaries WHERE routeId = :routeId")
    suspend fun getSummary(routeId: String): RsvpSummaryEntity?

    @Query("SELECT * FROM club_route_rsvp_summaries WHERE routeId IN (:routeIds)")
    suspend fun getSummariesForRoutes(routeIds: List<String>): List<RsvpSummaryEntity>

    @Query("SELECT COUNT(*) FROM club_routes_cache")
    suspend fun cachedRouteCount(): Int

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertRosterParticipants(participants: List<RideRosterCacheEntity>)

    @Query("SELECT * FROM ride_roster_cache WHERE routeId = :routeId ORDER BY userId")
    suspend fun getRosterParticipants(routeId: String): List<RideRosterCacheEntity>

    @Query("DELETE FROM ride_roster_cache WHERE routeId = :routeId")
    suspend fun deleteRosterForRoute(routeId: String)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertRouteState(state: RideRouteStateEntity)

    @Query("SELECT * FROM ride_route_state_cache WHERE routeId = :routeId")
    suspend fun getRouteState(routeId: String): RideRouteStateEntity?
}

/**
 * Implementación en memoria para tests JVM deterministas (sin SQLite nativo).
 * Espejo de [InMemoryPendingGamificationEventDao] en `core.gamification`.
 */
class InMemoryClubRouteDao : ClubRouteDao {

    private val routes = linkedMapOf<String, ClubRouteEntity>()
    private val rsvps = linkedMapOf<Pair<String, String>, RsvpEntity>()
    private val summaries = linkedMapOf<String, RsvpSummaryEntity>()
    private val roster = linkedMapOf<Pair<String, String>, RideRosterCacheEntity>()
    private val routeStates = linkedMapOf<String, RideRouteStateEntity>()

    override suspend fun upsertRoutes(items: List<ClubRouteEntity>) {
        items.forEach { routes[it.id] = it }
    }

    override suspend fun getRoutes(groupId: String): List<ClubRouteEntity> =
        routes.values
            .filter { it.groupId == groupId }
            .sortedWith(compareBy<ClubRouteEntity> { it.startsAt == null }.thenBy { it.startsAt })

    override suspend fun getRouteById(routeId: String): ClubRouteEntity? = routes[routeId]

    override suspend fun deleteStaleRoutes(groupId: String, keepIds: List<String>) {
        val keep = keepIds.toSet()
        routes.entries.removeAll { (_, route) -> route.groupId == groupId && route.id !in keep }
    }

    override suspend fun deleteAllRoutesForGroup(groupId: String) {
        routes.entries.removeAll { (_, route) -> route.groupId == groupId }
    }

    override suspend fun deleteRsvpsForRoute(routeId: String) {
        rsvps.keys.removeAll { it.first == routeId }
    }

    override suspend fun insertRsvps(items: List<RsvpEntity>) {
        items.forEach { rsvps[it.routeId to it.userId] = it }
    }

    override suspend fun getRsvps(routeId: String): List<RsvpEntity> =
        rsvps.values.filter { it.routeId == routeId }.sortedBy { it.respondedAt }

    override suspend fun getRsvpsForRoutes(routeIds: List<String>): List<RsvpEntity> {
        val ids = routeIds.toSet()
        return rsvps.values.filter { it.routeId in ids }.sortedBy { it.respondedAt }
    }

    override suspend fun upsertSummary(summary: RsvpSummaryEntity) {
        summaries[summary.routeId] = summary
    }

    override suspend fun getSummary(routeId: String): RsvpSummaryEntity? = summaries[routeId]

    override suspend fun getSummariesForRoutes(routeIds: List<String>): List<RsvpSummaryEntity> =
        routeIds.mapNotNull { summaries[it] }

    override suspend fun cachedRouteCount(): Int = routes.size

    override suspend fun upsertRosterParticipants(participants: List<RideRosterCacheEntity>) {
        participants.forEach { roster[it.routeId to it.userId] = it }
    }

    override suspend fun getRosterParticipants(routeId: String): List<RideRosterCacheEntity> =
        roster.values.filter { it.routeId == routeId }.sortedBy { it.userId }

    override suspend fun deleteRosterForRoute(routeId: String) {
        roster.keys.removeAll { it.first == routeId }
    }

    override suspend fun upsertRouteState(state: RideRouteStateEntity) {
        routeStates[state.routeId] = state
    }

    override suspend fun getRouteState(routeId: String): RideRouteStateEntity? = routeStates[routeId]
}
