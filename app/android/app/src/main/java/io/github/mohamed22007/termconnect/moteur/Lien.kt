package io.github.mohamed22007.termconnect.moteur

import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock
import org.json.JSONObject

/** Une connexion WebRTC ouverte. Elle peut mourir et être remplacée. */
interface Tunnel {
    /** false si le tunnel ne peut plus rien envoyer. */
    fun envoyer(octets: ByteArray): Boolean
    fun fermer()
}

/**
 * Flux d'octets continu entre l'app et le laptop (PROTOCOLE.md, section 4).
 * Il numérote les octets et renvoie ce qui manque quand un nouveau tunnel remplace l'ancien.
 */
class Lien(
    private val telephone: String,
    private var delai: Int,
    private val minuteur: ScheduledExecutorService,
    private val horloge: () -> Long,
    private val suite: Suite,
) {
    /** Appelée avec le verrou du lien : ne jamais attendre dedans. */
    interface Suite {
        /** Le laptop a accepté ce tunnel. */
        fun ouvert()
        /** Le tunnel a répondu à [sonder]. */
        fun repond() {}
        /** Le dernier tunnel est mort : il en faut un autre. */
        fun coupe()
        /** Terminé pour toujours. `raison` : celle de FIN, `delai` ou `version`. */
        fun fini(raison: String)
    }

    private val id = nouvelId()
    private val verrou = ReentrantLock()
    private val change = verrou.newCondition()

    private var numero = 0
    private var actif: Tunnel? = null
    /** Tunnel qui a envoyé BONJOUR et attend la réponse. */
    private var candidat: Tunnel? = null
    private var candidatDepuis = 0L
    private var candidatRecu = 0L
    private var dernierRecu = 0L
    private var dernierPing = 0L
    private var mortDepuis = 0L
    private var dejaOuvert = false
    private var sonde = false
    private var fini = false

    // Envoi : octets gardés jusqu'à leur confirmation.
    private class Morceau(val position: Long, val octets: ByteArray) { val fin get() = position + octets.size }
    private val gardes = ArrayDeque<Morceau>()
    private var confirme = 0L
    private var envoye = 0L

    // Réception
    private val recus = ArrayDeque<ByteArray>()
    private var debutPremier = 0
    private var recu = 0L
    private var lu = 0L
    private var annonce = 0L
    private var annoncePrevue = false

    private val battement = minuteur.scheduleWithFixedDelay({ battre() }, 1, 1, TimeUnit.SECONDS)

    val vivant get() = verrou.withLock { !fini }
    val connecte get() = verrou.withLock { actif != null }

    /** Un nouveau tunnel est ouvert : demander au laptop d'y commencer ou d'y reprendre le lien. */
    fun essayer(tunnel: Tunnel) = verrou.withLock {
        if (fini) return tunnel.fermer()
        candidat?.fermer()
        candidat = tunnel
        candidatDepuis = horloge()
        candidatRecu = recu
        val bonjour = JSONObject().put("version", 1).put("telephone", telephone).put("lien", id)
            .put("tunnel", ++numero).put("mode", if (dejaOuvert) "reprise" else "nouveau").put("recu", recu)
        if (!tunnel.envoyer(Trame.json(Trame.BONJOUR, bonjour))) perdu(tunnel)
    }

    fun recevoir(tunnel: Tunnel, trame: ByteArray): Unit = verrou.withLock {
        if (fini || (tunnel !== actif && tunnel !== candidat)) return
        try {
            val type = trame[0].toInt()
            if (tunnel === candidat) {
                when (type) {
                    Trame.BONJOUR -> adopter(tunnel, Trame.lireJson(trame))
                    Trame.FIN -> finir(Trame.lireJson(trame).optString("raison"))
                    else -> throw IOException("trame avant BONJOUR")
                }
                return
            }
            dernierRecu = horloge()
            when (type) {
                Trame.DONNEES -> ranger(trame)
                Trame.RECU -> confirmer(Trame.lirePosition(trame))
                Trame.PING -> envoyer(Trame.simple(Trame.PONG))
                Trame.PONG -> if (sonde) { sonde = false; suite.repond() }
                Trame.FIN -> finir(Trame.lireJson(trame).optString("raison"))
            }
        } catch (_: Exception) {
            // Trou ou trame abîmée : ce tunnel n'est plus fiable, le suivant reprendra.
            tunnel.fermer()
            perdu(tunnel)
        }
    }

    /** Ce tunnel est mort. */
    fun perdu(tunnel: Tunnel) = verrou.withLock {
        if (tunnel === candidat) {
            candidat = null
            if (actif == null && !fini) suite.coupe()
        } else if (tunnel === actif) {
            actif = null
            mortDepuis = horloge()
            if (candidat == null && !fini) suite.coupe()
        }
    }

    /** Demande au tunnel actif s'il marche encore, sans attendre le prochain battement. */
    fun sonder() = verrou.withLock {
        sonde = true
        envoyer(Trame.simple(Trame.PING))
    }

    fun reglerDelai(secondes: Int) = verrou.withLock {
        delai = secondes
        envoyerReglage()
    }

    /** Termine le lien. L'autre côté est prévenu si un tunnel marche encore. */
    fun fermer(raison: String) = verrou.withLock {
        if (!fini) {
            envoyer(Trame.json(Trame.FIN, JSONObject().put("raison", raison)))
            finir(raison)
        }
    }

    val entree = object : InputStream() {
        override fun read(): Int = ByteArray(1).let { if (read(it, 0, 1) < 0) -1 else it[0].toInt() and 255 }
        override fun available(): Int = verrou.withLock { (recu - lu).toInt() }
        override fun read(b: ByteArray, debut: Int, longueur: Int): Int = verrou.withLock {
            if (longueur == 0) return 0
            while (recus.isEmpty()) {
                if (fini) return -1
                change.await()
            }
            val premier = recus.first()
            val n = minOf(longueur, premier.size - debutPremier)
            premier.copyInto(b, debut, debutPremier, debutPremier + n)
            debutPremier += n
            if (debutPremier == premier.size) {
                recus.removeFirst()
                debutPremier = 0
            }
            lu += n
            annoncer()
            return n
        }
    }

    val sortie = object : OutputStream() {
        override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)
        override fun write(b: ByteArray, debut: Int, longueur: Int) = verrou.withLock {
            var i = debut
            while (i < debut + longueur) {
                while (!fini && envoye - confirme >= NON_CONFIRMES_MAX) change.await()
                if (fini) throw IOException("lien terminé")
                val n = minOf(debut + longueur - i, Trame.DONNEES_MAX)
                val morceau = Morceau(envoye, b.copyOfRange(i, i + n))
                gardes.addLast(morceau)
                envoye += n
                i += n
                envoyer(Trame.donnees(morceau.position, morceau.octets))
            }
        }
    }

    private fun adopter(tunnel: Tunnel, bonjour: JSONObject) {
        if (bonjour.getInt("version") != 1) return finir("version")
        val position = bonjour.getLong("recu")
        // Plus petit que `confirme` : un RECU de l'ancien tunnel est arrivé entre-temps. Le laptop a donc bien ces octets.
        if (position > envoye) return finir("lien_inconnu")
        val ancien = actif
        candidat = null
        actif = tunnel
        dernierRecu = horloge()
        dernierPing = dernierRecu
        dejaOuvert = true
        annonce = maxOf(annonce, candidatRecu)
        confirmer(position)
        envoyerReglage()
        for (m in gardes.toList()) {
            val saut = maxOf(0, position - m.position).toInt()
            if (!envoyer(Trame.donnees(m.position + saut, m.octets, saut))) break
        }
        ancien?.fermer()
        suite.ouvert()
    }

    private fun ranger(trame: ByteArray) {
        val position = Trame.lirePosition(trame)
        if (position > recu) throw IOException("trou")
        val debut = 9 + (recu - position)
        if (debut >= trame.size) return
        val neufs = trame.copyOfRange(debut.toInt(), trame.size)
        recus.addLast(neufs)
        recu += neufs.size
        change.signalAll()
    }

    private fun confirmer(position: Long) {
        if (position > envoye) throw IOException("position impossible")
        if (position <= confirme) return
        confirme = position
        while (gardes.isNotEmpty() && gardes.first().fin <= position) gardes.removeFirst()
        change.signalAll()
    }

    /** RECU suit la lecture : la mémoire de réception reste ainsi limitée, comme côté envoi. */
    private fun annoncer() {
        if (lu - annonce >= 64 * 1024) {
            envoyerRecu()
        } else if (!annoncePrevue && !fini) {
            annoncePrevue = true
            minuteur.schedule({ verrou.withLock { annoncePrevue = false; if (lu > annonce) envoyerRecu() } }, 200, TimeUnit.MILLISECONDS)
        }
    }

    private fun envoyerRecu() {
        if (envoyer(Trame.recu(lu))) annonce = lu
    }

    private fun envoyerReglage() = envoyer(Trame.json(Trame.REGLAGE, JSONObject().put("delai", delai)))

    private fun envoyer(trame: ByteArray): Boolean {
        val tunnel = actif ?: return false
        if (tunnel.envoyer(trame)) return true
        tunnel.fermer()
        perdu(tunnel)
        return false
    }

    fun battre(): Unit = verrou.withLock {
        if (fini) return
        val maintenant = horloge()
        candidat?.let { if (maintenant - candidatDepuis >= TUNNEL_MORT_MS) { it.fermer(); perdu(it) } }
        val tunnel = actif
        if (tunnel == null) {
            if (dejaOuvert && maintenant - mortDepuis >= delai * 1000L) finir("delai")
        } else if (maintenant - dernierRecu >= TUNNEL_MORT_MS) {
            tunnel.fermer()
            perdu(tunnel)
        } else if (maintenant - dernierPing >= PING_MS) {
            dernierPing = maintenant
            envoyer(Trame.simple(Trame.PING))
        }
    }

    private fun finir(raison: String) {
        fini = true
        battement.cancel(false)
        actif?.fermer()
        candidat?.fermer()
        actif = null
        candidat = null
        gardes.clear()
        change.signalAll()
        suite.fini(raison)
    }

    companion object {
        /** Le protocole autorise 4 Mio. 1 Mio suffit, et garde le terminal rapide pendant un envoi. */
        const val NON_CONFIRMES_MAX = 1024 * 1024
        const val TUNNEL_MORT_MS = 15_000L
        const val PING_MS = 5_000L
    }
}
