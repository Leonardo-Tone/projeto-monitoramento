package com.vigia.app.notifications

import android.app.KeyguardManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.vigia.app.MainActivity
import com.vigia.app.ui.theme.VigiaPill
import com.vigia.app.ui.theme.VigiaTheme

class FullScreenAlarmActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
            getSystemService(KeyguardManager::class.java)?.requestDismissKeyguard(this, null)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON,
            )
        }

        val title = intent.getStringExtra(AlarmDispatcher.EXTRA_TITLE).orEmpty().ifBlank { "Vigia · Alarme Extremo" }
        val body = intent.getStringExtra(AlarmDispatcher.EXTRA_BODY).orEmpty()
        val productName = intent.getStringExtra(AlarmDispatcher.EXTRA_PRODUCT_NAME).orEmpty()
        val pixCode = intent.getStringExtra(AlarmDispatcher.EXTRA_PIX_CODE).orEmpty()

        setContent {
            VigiaTheme(darkTheme = true) {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(Color(0xFF191A18))
                        .padding(28.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    VigiaPill(
                        text = "VIGIA · ALARME EXTREMO",
                        backgroundColor = Color(0xFF402D24),
                        contentColor = Color(0xFFFFB18A),
                    )
                    Spacer(Modifier.height(20.dp))
                    Icon(
                        imageVector = Icons.Default.NotificationsActive,
                        contentDescription = null,
                        tint = Color(0xFFFFB18A),
                        modifier = Modifier.size(68.dp),
                    )
                    Spacer(Modifier.height(20.dp))
                    Text(
                        text = title,
                        style = MaterialTheme.typography.headlineSmall,
                        fontWeight = FontWeight.Bold,
                        color = Color(0xFFF0EFE8),
                        textAlign = TextAlign.Center,
                    )
                    if (productName.isNotBlank()) {
                        Spacer(Modifier.height(8.dp))
                        Text(
                            text = productName,
                            style = MaterialTheme.typography.titleMedium,
                            color = Color(0xFFD4D3C9),
                            textAlign = TextAlign.Center,
                        )
                    }
                    if (body.isNotBlank()) {
                        Spacer(Modifier.height(10.dp))
                        Text(
                            text = body,
                            style = MaterialTheme.typography.bodyLarge,
                            color = Color(0xFFAEAFA5),
                            textAlign = TextAlign.Center,
                        )
                    }
                    Spacer(Modifier.height(36.dp))

                    if (pixCode.isNotBlank()) {
                        Button(
                            onClick = {
                                val clipboard = getSystemService(ClipboardManager::class.java)
                                clipboard?.setPrimaryClip(ClipData.newPlainText("PIX Vigia", pixCode))
                                Toast.makeText(this@FullScreenAlarmActivity, "Código PIX copiado!", Toast.LENGTH_SHORT).show()
                                AlarmDispatcher.stopExtremeAlarm(this@FullScreenAlarmActivity)
                                finish()
                            },
                            shape = RoundedCornerShape(8.dp),
                            modifier = Modifier.fillMaxWidth().height(52.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = Color(0xFF235E43), contentColor = Color.White),
                        ) {
                            Text("Copiar código PIX e silenciar", fontWeight = FontWeight.SemiBold)
                        }
                        Spacer(Modifier.height(12.dp))
                    }

                    Button(
                        onClick = {
                            AlarmDispatcher.stopExtremeAlarm(this@FullScreenAlarmActivity)
                            startActivity(
                                Intent(this@FullScreenAlarmActivity, MainActivity::class.java).apply {
                                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                                },
                            )
                            finish()
                        },
                        shape = RoundedCornerShape(8.dp),
                        modifier = Modifier.fillMaxWidth().height(52.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFA73E19), contentColor = Color.White),
                    ) {
                        Text("Abrir Vigia e silenciar", fontWeight = FontWeight.SemiBold)
                    }
                    Spacer(Modifier.height(12.dp))
                    OutlinedButton(
                        onClick = {
                            AlarmDispatcher.stopExtremeAlarm(this@FullScreenAlarmActivity)
                            finish()
                        },
                        shape = RoundedCornerShape(8.dp),
                        border = BorderStroke(1.dp, Color(0xFF41423B)),
                        modifier = Modifier.fillMaxWidth().height(50.dp),
                    ) {
                        Text("Apenas silenciar alarme", color = Color(0xFFF0EFE8))
                    }
                }
            }
        }
    }
}
