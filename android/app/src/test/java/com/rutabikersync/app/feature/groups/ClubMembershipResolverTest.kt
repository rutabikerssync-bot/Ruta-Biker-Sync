package com.rutabikersync.app.feature.groups

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ClubMembershipResolverTest {

    private fun group(
        id: String,
        principalLeaderId: String = "leader-1",
        leaderIds: List<String> = listOf(principalLeaderId),
        members: List<ClubMemberModel> = emptyList(),
        localMembership: ClubMembership? = null
    ) = ClubGroupModel(
        id = id,
        countryCode = "VE",
        name = "Club $id",
        nameNormalized = "club $id",
        logoPhashHex = "0000000000000000",
        principalLeaderId = principalLeaderId,
        leaderIds = leaderIds,
        members = members,
        localMembership = localMembership
    )

    @Test
    fun `miembro con roster vacio y membresia cacheada ve su club desde el primer render`() {
        val cached = group(id = "club-a", members = emptyList(), localMembership = ClubMembership.MEMBER)

        assertTrue(ClubMembershipResolver.isMember(cached, "user-1"))
        assertEquals("club-a", ClubMembershipResolver.primaryGroup(listOf(cached), "user-1")?.id)
    }

    @Test
    fun `sin membresia conocida ni roster el club ajeno no es primario`() {
        val ajeno = group(id = "club-b", members = emptyList())

        assertFalse(ClubMembershipResolver.isMember(ajeno, "user-1"))
        assertNull(ClubMembershipResolver.primaryGroup(listOf(ajeno), "user-1"))
    }

    @Test
    fun `lider principal sigue siendo reconocido aunque la membresia sea nula`() {
        val liderado = group(id = "club-c", principalLeaderId = "user-1", members = emptyList())

        assertTrue(ClubMembershipResolver.isMember(liderado, "user-1"))
    }

    @Test
    fun `prioriza el club con membresia cacheada sobre clubes sin roster`() {
        val sinRoster = group(id = "club-d", members = emptyList())
        val conMembresia = group(id = "club-e", members = emptyList(), localMembership = ClubMembership.MEMBER)

        val primary = ClubMembershipResolver.primaryGroup(listOf(sinRoster, conMembresia), "user-1")

        assertEquals("club-e", primary?.id)
    }

    @Test
    fun `un miembro en roster tambien es reconocido`() {
        val member = ClubMemberModel(
            userId = "user-1",
            displayName = "Piloto",
            bikeModel = "Moto",
            statusKind = MemberStatusKind.FULL,
            clubRole = null,
            isLeader = false,
            isFounder = false,
            paymentSemaphore = PaymentSemaphore.GREEN,
            validRides = 0
        )
        val club = group(id = "club-f", members = listOf(member))

        assertTrue(ClubMembershipResolver.isMember(club, "user-1"))
    }
}
