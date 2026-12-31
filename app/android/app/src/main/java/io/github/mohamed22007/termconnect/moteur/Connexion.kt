package io.github.mohamed22007.termconnect.moteur

import android.content.Context
import android.os.SystemClock
import java.util.concurrent.ExecutorService
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import org.json.JSONObject

/**
 * De `connecter` à la déconnexion définitive : rendez-vous, tunnels successifs, lien et session SSH
 * (AD-1, AD-2). Tout se passe sur `fil`, sauf [attendreSsh].
 */
class Connexion(
    private val contexte: Context,
    private val fil: ScheduledExecutorService,
    private val bassin: ExecutorService,
    private val reseau: Reseau,
    private val secrets: Secrets,
    private var delai: Int,
    private val suite: Suite,
) {
    interface Suite {
        fun etat(etat: String)
        /** `code` null : fermeture demandée par l'utilisateur. */
        fun fini(code: CodeErreur?)
    }

    private val rdv = Rendezvous(secrets.rdv, secrets.secret, fil, { essai?.envoyer() }, ::recevoirRdv)
    private var essai: Essai? = null
    private var lien: Lien? = null
    private var ssh: Ssh? = null
    private var dejaConnecte = false
    /** Le lien actuel a un tunnel accepté par le laptop. */
    private var relie = false
    private var fini = false
    private var echecs = 0
    private var dernierEchec = CodeErreur.laptop_injoignable
    private var prochain: ScheduledFuture<*>? = null
    /** Fin des essais quand aucun lien ne compte lui-même le délai. */
    private var limite: ScheduledFuture<*>? = null
    private var coupeDepuis = 0L
    private var arreterReseau: (() -> Unit)? = null

    fun demarrer() {
        suite.etat("connexion")
        if (!reseau.present) return finir(CodeErreur.pas_internet)
        rdv.ouvrir()
        arreterReseau = reseau.surveiller({ fil.execute { reseauPerdu() } }) {
            fil.execute { if (!fini && dejaConnecte) { rdv.ouvrir(); relancer() } }
        }
        essayer()
    }

    fun reglerDelai(secondes: Int) {
        delai = secondes
        lien?.reglerDelai(secondes)
    }

    fun arreter() {
        lien?.fermer("utilisateur")
        finir(null)
    }

    /** Le tunnel marche peut-être encore, par un autre chemin : il reste ouvert, et sa réponse remettra « connecté ». */
    private fun reseauPerdu() {
        if (fini || ssh == null || lien?.connecte != true) return
        suite.etat("reconnexion")
        lien?.sonder()
    }

    /** Un nouvel essai tout de suite. L'ancien tunnel, s'il marche encore, reste ouvert. */
    private fun relancer() {
        echecs = 0
        essayer()
    }

    private fun essayer() {
        if (fini) return
        prochain?.cancel(false)
        essai?.annuler()
        // Première connexion : 30 secondes, comme promis à l'écran. Ensuite, des essais plus courts.
        val limites = if (dejaConnecte) Essai.Limites(15_000, 15_000) else Essai.Limites(30_000, 30_000)
        essai = Essai(contexte, fil, reseau, rdv, "lien", limites, suite = object : Essai.Suite {
            override fun ouvert(tunnel: TunnelWebRtc) = (lien ?: nouveauLien()).essayer(tunnel)
            override fun message(tunnel: TunnelWebRtc, octets: ByteArray) { lien?.recevoir(tunnel, octets) }
            override fun faible(tunnel: TunnelWebRtc) { if (dejaConnecte) relancer() }
            override fun mort(tunnel: TunnelWebRtc) { lien?.perdu(tunnel) }
            override fun echec(code: CodeErreur) = echouer(code)
        })
    }

    private fun echouer(code: CodeErreur) {
        if (fini) return
        essai?.annuler()
        essai = null
        if (code == CodeErreur.acces_retire || code == CodeErreur.version || !dejaConnecte) return finir(code)
        dernierEchec = code
        // Tant que l'ancien tunnel marche, quelques essais suffisent.
        if (lien?.connecte == true && echecs >= ATTENTES.size) return
        prochain = fil.schedule({ essayer() }, ATTENTES[minOf(echecs, ATTENTES.size - 1)], TimeUnit.SECONDS)
        echecs++
    }

    private fun recevoirRdv(m: JSONObject) {
        if (m.optString("type") != "rappel") essai?.recevoir(m)
        // Rappel : l'adresse du laptop a changé.
        else if (dejaConnecte && essai == null) relancer()
    }

    private fun nouveauLien(): Lien {
        lateinit var neuf: Lien
        fun siActuel(action: () -> Unit) = fil.execute { if (!fini && lien === neuf) action() }
        neuf = Lien(secrets.telephone, delai, fil, SystemClock::elapsedRealtime, object : Lien.Suite {
            override fun ouvert() = siActuel {
                relie = true
                essai = null
                prochain?.cancel(false)
                echecs = 0
                if (ssh == null) ouvrirSsh(neuf) else suite.etat("connecte")
            }
            override fun repond() = siActuel { if (ssh != null && neuf.connecte) suite.etat("connecte") }
            override fun coupe() = siActuel {
                if (!dejaConnecte) return@siActuel finir(CodeErreur.p2p_bloque)
                if (!relie) return@siActuel echouer(CodeErreur.laptop_injoignable)
                relie = false
                coupeDepuis = SystemClock.elapsedRealtime()
                suite.etat("reconnexion")
                relancer()
            }
            override fun fini(raison: String) = siActuel {
                when (raison) {
                    "stop" -> finir(CodeErreur.laptop_injoignable)
                    "revoque" -> finir(CodeErreur.acces_retire)
                    "version" -> finir(CodeErreur.version)
                    "utilisateur" -> finir(null)
                    "lien_inconnu" -> recommencer()
                    else -> finir(dernierEchec)
                }
            }
        })
        lien = neuf
        return neuf
    }

    /** Le lien est perdu, par exemple parce que le programme a redémarré : nouvelle session SSH, dans le même délai. */
    private fun recommencer() {
        if (!dejaConnecte) return finir(CodeErreur.laptop_injoignable)
        if (limite == null) {
            // Le laptop a pu oublier le lien avant que la coupure soit vue ici.
            if (relie) coupeDepuis = SystemClock.elapsedRealtime()
            val reste = coupeDepuis + delai * 1000L - SystemClock.elapsedRealtime()
            limite = fil.schedule({ finir(dernierEchec) }, reste, TimeUnit.MILLISECONDS)
        }
        lien?.fermer("utilisateur")
        lien = null
        relie = false
        changerSsh(null)
        suite.etat("reconnexion")
        echouer(CodeErreur.laptop_injoignable)
    }

    private fun ouvrirSsh(lien: Lien) {
        lateinit var neuf: Ssh
        neuf = Ssh(lien, secrets) { fil.execute { if (!fini && ssh === neuf) { coupeDepuis = SystemClock.elapsedRealtime(); recommencer() } } }
        bassin.execute {
            val erreur = try { neuf.connecter(); null } catch (e: Erreur) { e.code }
            fil.execute {
                when {
                    fini || this.lien !== lien -> neuf.fermer()
                    erreur == null -> {
                        dejaConnecte = true
                        limite?.cancel(false)
                        limite = null
                        changerSsh(neuf)
                        suite.etat(if (lien.connecte) "connecte" else "reconnexion")
                    }
                    !dejaConnecte || erreur != CodeErreur.laptop_injoignable -> { lien.fermer("utilisateur"); finir(erreur) }
                    else -> recommencer()
                }
            }
        }
        fil.schedule({ if (!fini && this.lien === lien && ssh == null) recommencer() }, 30, TimeUnit.SECONDS)
    }

    private val attente = Object()

    private fun changerSsh(nouvelle: Ssh?) = synchronized(attente) {
        val ancienne = ssh
        ssh = nouvelle
        attente.notifyAll()
        ancienne?.let { bassin.execute { it.fermer() } }
    }

    /** Attend une session vivante pendant les reconnexions. null : la connexion est finie. Pas sur `fil`. */
    fun attendreSsh(): Ssh? = synchronized(attente) {
        while (true) {
            if (fini) return null
            ssh?.let { if (it.vivante) return it }
            attente.wait(1000)
        }
        @Suppress("UNREACHABLE_CODE") null
    }

    /** Relance un travail permanent dans chaque nouvelle session, jusqu'à la fin de la connexion. */
    fun pourChaqueSession(travail: (Ssh) -> Unit) {
        while (true) {
            val ssh = attendreSsh() ?: return
            runCatching { travail(ssh) }
            Thread.sleep(1000)
        }
    }

    private fun finir(code: CodeErreur?) {
        if (fini) return
        synchronized(attente) { fini = true }
        essai?.annuler()
        prochain?.cancel(false)
        limite?.cancel(false)
        arreterReseau?.invoke()
        rdv.fermer()
        lien?.fermer("utilisateur")
        changerSsh(null)
        suite.fini(code)
    }

    private companion object {
        /** Secondes entre deux essais. Le premier part tout de suite. */
        val ATTENTES = longArrayOf(2, 5, 10, 15)
    }
}
