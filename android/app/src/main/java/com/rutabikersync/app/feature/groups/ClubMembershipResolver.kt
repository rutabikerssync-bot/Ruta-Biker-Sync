package com.rutabikersync.app.feature.groups

/**
 * Resuelve el club primario del usuario sin depender de que el roster haya cargado.
 *
 * Antes bastaba con mirar `members`/`leaderIds`, que llegan de `/groups/:id/members`.
 * En arranque en frío la caché restaura los clubes con `members = emptyList()`, así
 * que un miembro no veía su club hasta que terminaba la sincronización. Persistir
 * `localMembership` (líder o miembro) cierra esa ventana.
 *
 * No concede permisos: publicar rutas sigue dependiendo de `principalLeaderId`
 * o `leaderIds` (lógica de `group_leaders` intacta).
 */
object ClubMembershipResolver {

    fun isMember(group: ClubGroupModel, userId: String?): Boolean {
        if (group.localMembership != null) return true
        if (userId.isNullOrBlank()) return false
        return group.principalLeaderId == userId ||
            group.leaderIds.contains(userId) ||
            group.members.any { it.userId == userId }
    }

    fun primaryGroup(groups: List<ClubGroupModel>, userId: String?): ClubGroupModel? =
        groups.firstOrNull { isMember(it, userId) }
}
