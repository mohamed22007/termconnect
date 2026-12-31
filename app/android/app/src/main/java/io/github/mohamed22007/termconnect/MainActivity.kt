package io.github.mohamed22007.termconnect

import android.os.Bundle
import android.view.View
import android.view.ViewGroup.LayoutParams
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import androidx.activity.enableEdgeToEdge
import com.getcapacitor.BridgeActivity

class MainActivity : BridgeActivity() {
    /** Cache la page quand l'app n'est plus devant. */
    private lateinit var rideau: View

    override fun onCreate(etat: Bundle?) {
        registerPlugin(MoteurPlugin::class.java)
        super.onCreate(etat)
        enableEdgeToEdge()
        // L'aperçu des apps récentes ne montre ni terminal ni fichier.
        setRecentsScreenshotEnabled(false)
        rideau = View(this).apply { setBackgroundColor(getColor(R.color.petrole)); visibility = View.GONE }
        addContentView(rideau, LayoutParams(MATCH_PARENT, MATCH_PARENT))
    }

    /** Ouvertes depuis l'app, les apps récentes montrent d'abord son écran en direct, sans cet aperçu. */
    override fun onTopResumedActivityChanged(devant: Boolean) {
        super.onTopResumedActivityChanged(devant)
        rideau.visibility = if (devant) View.GONE else View.VISIBLE
    }
}
