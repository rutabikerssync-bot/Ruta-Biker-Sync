package com.rutabikersync.app.feature.splash

import android.content.Intent
import android.net.Uri
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.rutabikersync.app.BuildConfig
import com.rutabikersync.app.R
import kotlinx.coroutines.delay

/**
 * Splash visual:no bloquea la entrada a la app con peticiones de red.
 * La comprobación de versión corre en paralelo desde MainActivity y muestra
 * [ForceUpdateDialog] si el backend exige actualización obligatoria.
 */
@Composable
fun SplashScreen(
    onNavigateToApp: () -> Unit
) {
    val progressAnim = remember { Animatable(0.1f) }

    LaunchedEffect(Unit) {
        progressAnim.animateTo(
            targetValue = 0.6f,
            animationSpec = tween(durationMillis = 200, easing = LinearEasing)
        )
        progressAnim.animateTo(
            targetValue = 1.0f,
            animationSpec = tween(durationMillis = 120, easing = LinearEasing)
        )
        delay(80)
        onNavigateToApp()
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    colors = listOf(Color(0xFF0B0E14), Color(0xFF121620), Color(0xFF090A0F))
                )
            ),
        contentAlignment = Alignment.Center
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
            modifier = Modifier.padding(32.dp)
        ) {
            // Logo Oficial Estampado
            Box(
                modifier = Modifier
                    .size(136.dp)
                    .shadow(24.dp, shape = CircleShape, spotColor = Color(0xFFE5B869))
                    .clip(CircleShape)
                    .background(Color(0xFF161922))
                    .border(2.dp, Color(0xFFE5B869), CircleShape),
                contentAlignment = Alignment.Center
            ) {
                Image(
                    painter = painterResource(id = R.drawable.ic_logo_ruta_biker_sync),
                    contentDescription = "Logo Ruta Biker Sync",
                    modifier = Modifier.size(118.dp)
                )
            }

            Spacer(modifier = Modifier.height(28.dp))

            Text(
                text = "RUTA BIKER SYNC",
                color = Color.White,
                fontSize = 24.sp,
                fontWeight = FontWeight.ExtraBold,
                letterSpacing = 2.sp
            )

            Text(
                text = "HERMANDAD Y MALLA TÁCTICA OFF-GRID",
                color = Color(0xFFE5B869),
                fontSize = 11.sp,
                fontWeight = FontWeight.Bold,
                letterSpacing = 1.5.sp
            )

            Spacer(modifier = Modifier.height(48.dp))

            // Barra de Progreso Dark Elite
            LinearProgressIndicator(
                progress = { progressAnim.value },
                modifier = Modifier
                    .fillMaxWidth(0.75f)
                    .height(6.dp)
                    .clip(RoundedCornerShape(6.dp)),
                color = Color(0xFFE5B869),
                trackColor = Color(0xFF262C3A),
            )

            Spacer(modifier = Modifier.height(16.dp))

            Text(
                text = "Preparando cabina táctica...",
                color = Color(0xFF94A3B8),
                fontSize = 13.sp,
                textAlign = TextAlign.Center
            )

            Spacer(modifier = Modifier.height(32.dp))

            Text(
                text = "v${BuildConfig.VERSION_NAME} (Build ${BuildConfig.VERSION_CODE})",
                color = Color(0xFF475569),
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium
            )
        }
    }
}

/** Diálogo bloqueante de actualización obligatoria, ahora por encima de toda la app. */
@Composable
fun ForceUpdateDialog(
    updateUrl: String,
    releaseNotes: String
) {
    val context = LocalContext.current
    AlertDialog(
        onDismissRequest = { /* Bloqueante: no permite descartar */ },
        containerColor = Color(0xFF161922),
        shape = RoundedCornerShape(20.dp),
        title = {
            Text(
                text = "🚀 Actualización Requerida",
                color = Color(0xFFE5B869),
                fontWeight = FontWeight.Bold,
                fontSize = 18.sp
            )
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = releaseNotes,
                    color = Color(0xFFCBD5E1),
                    fontSize = 14.sp
                )
                Text(
                    text = "Para garantizar la integridad de cifrado de bóveda, la malla BLE y los protocolos de emergencia vial, actualiza la aplicación.",
                    color = Color(0xFF94A3B8),
                    fontSize = 12.sp
                )
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(updateUrl)).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    context.startActivity(intent)
                },
                colors = ButtonDefaults.buttonColors(
                    containerColor = Color(0xFFE5B869),
                    contentColor = Color(0xFF0F1117)
                ),
                shape = RoundedCornerShape(12.dp)
            ) {
                Text("Actualizar en Play Store", fontWeight = FontWeight.Bold)
            }
        }
    )
}
