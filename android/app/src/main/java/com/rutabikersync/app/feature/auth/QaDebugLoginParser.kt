package com.rutabikersync.app.feature.auth

import com.rutabikersync.app.feature.groups.AccountType

/**
 * Parameters parsed from `rbs://debug/qa-login?alias=...&email=...&role=leader|rider`.
 * Strictly gated by `BuildConfig.DEBUG` at the call site in `MainActivity`.
 */
data class QaDebugLoginRequest(
    val uid: String,
    val email: String,
    val alias: String,
    val role: AccountType,
    val motorcycleBrand: String = "Yamaha",
    val motorcycleModel: String = "Tenere 700"
)

object QaDebugLoginParser {

    const val DEFAULT_QA_EMAIL = "qa.rider@rutabikersync.local"
    const val DEFAULT_QA_ALIAS = "Piloto QA"
    const val DEFAULT_QA_UID = "qa-debug-rider-001"

    fun parse(
        aliasParam: String?,
        emailParam: String?,
        roleParam: String?
    ): QaDebugLoginRequest {
        val cleanAlias = aliasParam?.trim()?.takeIf { it.length >= 2 } ?: DEFAULT_QA_ALIAS
        val cleanEmail = emailParam?.trim()?.lowercase()?.takeIf { it.contains('@') } ?: DEFAULT_QA_EMAIL
        val role = when (roleParam?.trim()?.lowercase()) {
            "rider", "member", "miembro" -> AccountType.MEMBER
            else -> AccountType.LEADER
        }
        val uid = if (cleanEmail == DEFAULT_QA_EMAIL) {
            DEFAULT_QA_UID
        } else {
            "qa-${cleanEmail.hashCode().toUInt().toString(16)}"
        }
        return QaDebugLoginRequest(
            uid = uid,
            email = cleanEmail,
            alias = cleanAlias,
            role = role
        )
    }

    /**
     * Populates a complete, deterministic QA biker profile in [repository] so emulator
     * testing can inspect every authenticated screen without Google Play Sign-In.
     */
    fun applyToRepository(
        repository: IProfileRepository,
        request: QaDebugLoginRequest
    ): UserProfile {
        repository.setAuthenticated(
            uid = request.uid,
            email = request.email,
            displayName = request.alias,
            photoUrl = null
        )
        val profile = UserProfile(
            uid = request.uid,
            email = request.email,
            aliasBiker = request.alias,
            motorcycleBrand = request.motorcycleBrand,
            motorcycleModel = request.motorcycleModel,
            motorcycleDisplacement = 689,
            motorcycleYear = 2024,
            motorcycleColor = "Negro Mate",
            pinColorHex = "#E5B869",
            emergencyContactName = "Contacto QA",
            emergencyContactPhone = "+584120000000",
            bloodType = BloodType.O_POS
        )
        repository.saveUserProfile(profile)
        repository.saveUserRole(request.role)
        return profile
    }
}
