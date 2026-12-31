package io.github.mohamed22007.termconnect

import android.os.Bundle
import androidx.activity.enableEdgeToEdge
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    override fun onCreate(etat: Bundle?) {
        registerPlugin(MoteurPlugin::class.java)
        super.onCreate(etat)
        enableEdgeToEdge()
        // L'aperçu des apps récentes ne montre ni terminal ni fichier.
        setRecentsScreenshotEnabled(false)
    }
}
