package com.rutabikersync.app.feature.update

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close

/** Confirmación sideload: la obligatoria no ofrece "Ahora no", pero sí exige pulsar "Instalar". */
@Composable
fun AppUpdateDialog(
    update: AppUpdateResponse,
    onInstall: () -> Unit,
    onPostpone: () -> Unit,
    installing: Boolean = false
) {
    AlertDialog(
        onDismissRequest = { if (!update.mandatory && !installing) onPostpone() },
        containerColor = Color(0xFF161922),
        shape = RoundedCornerShape(20.dp),
        title = {
            Text(
                text = "🚀 Actualización ${update.versionName}",
                color = Color(0xFFE5B869),
                fontWeight = FontWeight.Bold,
                fontSize = 18.sp
            )
        },
        text = {
            Text(
                text = update.releaseNotes.ifBlank { "Nueva versión disponible para rodar con seguridad." },
                color = Color(0xFFCBD5E1),
                fontSize = 14.sp
            )
        },
        confirmButton = {
            Button(
                onClick = onInstall,
                enabled = !installing,
                colors = ButtonDefaults.buttonColors(
                    containerColor = Color(0xFFE5B869),
                    contentColor = Color(0xFF0F1117)
                ),
                shape = RoundedCornerShape(12.dp)
            ) {
                Text(if (installing) "Instalando…" else "Instalar", fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = {
            if (!update.mandatory) {
                TextButton(onClick = onPostpone, enabled = !installing) {
                    Text("Ahora no", color = Color(0xFF94A3B8))
                }
            }
        }
    )
}

/** Aviso no bloqueante de mantenimiento: se pinta encima de la pantalla y se puede cerrar. */
@Composable
fun MaintenanceBanner(
    config: AppConfigResponse,
    onDismiss: () -> Unit
) {
    val banner = config.values.maintenanceBanner
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .padding(12.dp),
        colors = CardDefaults.cardColors(containerColor = Color(0xFF2A2114)),
        shape = RoundedCornerShape(14.dp)
    ) {
        Row(
            modifier = Modifier.padding(12.dp),
            verticalAlignment = Alignment.Top
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = banner.title.ifBlank { "Mantenimiento" },
                    color = Color(0xFFE5B869),
                    fontWeight = FontWeight.Bold,
                    fontSize = 14.sp
                )
                if (banner.message.isNotBlank()) {
                    Text(
                        text = banner.message,
                        color = Color(0xFFCBD5E1),
                        fontSize = 12.sp,
                        modifier = Modifier.padding(top = 4.dp)
                    )
                }
            }
            IconButton(onClick = onDismiss) {
                Icon(
                    imageVector = Icons.Default.Close,
                    contentDescription = "Cerrar aviso de mantenimiento",
                    tint = Color(0xFFE5B869)
                )
            }
        }
    }
}
