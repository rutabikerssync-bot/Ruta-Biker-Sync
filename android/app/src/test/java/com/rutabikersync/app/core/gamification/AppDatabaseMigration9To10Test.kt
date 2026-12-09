package com.rutabikersync.app.core.gamification

import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import com.rutabikersync.app.core.clubroutes.ClubRouteEntity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Proxy

class AppDatabaseMigration9To10Test {

    @Test
    fun `AppDatabase declara version 10 y MIGRATION_9_10 agrega las 4 columnas nullable de ciclo de vida`() {
        assertEquals("AppDatabase debe estar en version 10", 10, AppDatabase.DB_VERSION)

        val migration: Migration = AppDatabase.MIGRATION_9_10

        assertEquals(9, migration.startVersion)
        assertEquals(10, migration.endVersion)

        val executedSql = mutableListOf<String>()
        val recordingDb = Proxy.newProxyInstance(
            SupportSQLiteDatabase::class.java.classLoader,
            arrayOf(SupportSQLiteDatabase::class.java)
        ) { _, method, args ->
            if (method.name == "execSQL" && args != null && args.isNotEmpty() && args[0] is String) {
                executedSql.add(args[0] as String)
            }
            null
        } as SupportSQLiteDatabase

        migration.migrate(recordingDb)

        val expectedColumns = listOf(
            "outboundStartedAt",
            "destinationReachedAt",
            "returnStartedAt",
            "completedAt"
        )
        assertEquals(
            expectedColumns.map { "ALTER TABLE club_routes_cache ADD COLUMN $it TEXT" },
            executedSql
        )

        // Verifica que las 4 propiedades existen como String? en ClubRouteEntity
        val entityFieldNames = ClubRouteEntity::class.java.declaredFields.map { it.name }.toSet()
        for (col in expectedColumns) {
            assertTrue("ClubRouteEntity debe declarar $col", col in entityFieldNames)
            assertEquals(String::class.java, ClubRouteEntity::class.java.getDeclaredField(col).type)
        }
    }
}
