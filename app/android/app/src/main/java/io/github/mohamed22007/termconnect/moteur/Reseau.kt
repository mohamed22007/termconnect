package io.github.mohamed22007.termconnect.moteur

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities

class Reseau(contexte: Context) {
    private val gestion = contexte.getSystemService(ConnectivityManager::class.java)

    private fun possede(capacite: Int) =
        gestion.getNetworkCapabilities(gestion.activeNetwork)?.hasCapability(capacite) == true

    val present get() = possede(NetworkCapabilities.NET_CAPABILITY_INTERNET)

    /** Aucun serveur de rendez-vous ne répond : la faute au réseau du téléphone, ou aux serveurs ? */
    fun panneRendezvous() =
        if (present && possede(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) CodeErreur.rendezvous_panne else CodeErreur.pas_internet

    /** `action` : le téléphone vient d'obtenir un réseau, ou d'en changer. `perdu` : il n'en a plus. Renvoie de quoi arrêter. */
    fun surveiller(perdu: () -> Unit, action: () -> Unit): () -> Unit {
        var actuel = gestion.activeNetwork
        val suivi = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(reseau: Network) {
                if (reseau != actuel) { actuel = reseau; action() }
            }
            override fun onLost(reseau: Network) { actuel = null; perdu() }
        }
        gestion.registerDefaultNetworkCallback(suivi)
        return { gestion.unregisterNetworkCallback(suivi) }
    }
}
