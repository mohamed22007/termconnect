package io.github.mohamed22007.termconnect

import android.os.Bundle
import android.view.View
import androidx.activity.enableEdgeToEdge
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    override fun onCreate(etat: Bundle?) {
        registerPlugin(MoteurPlugin::class.java)
        super.onCreate(etat)
        enableEdgeToEdge()
        // Le gestionnaire de mots de passe ne propose jamais de garder le code ou une commande.
        bridge.webView.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        // L'aperçu des apps récentes ne montre ni terminal ni fichier.
        setRecentsScreenshotEnabled(false)
    }
}
