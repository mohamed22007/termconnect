package io.github.mohamed22007.termconnect.moteur

import android.content.Context
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.webrtc.RtcCertificatePem

/** Une tentative : une offre, la réponse du laptop, puis un tunnel ouvert. Tout se passe sur `fil`. */
class Essai(
    contexte: Context,
    private val fil: ScheduledExecutorService,
    private val reseau: Reseau,
    private val rdv: Rendezvous,
    canal: String,
    private val limites: Limites,
    private val certificat: RtcCertificatePem? = null,
    /** Empreinte SHA-256 exigée pour le certificat du laptop. */
    private val certLaptop: ByteArray? = null,
    private val suite: Suite,
) {
    interface Suite {
        fun ouvert(tunnel: TunnelWebRtc)
        fun message(tunnel: TunnelWebRtc, octets: ByteArray)
        fun faible(tunnel: TunnelWebRtc) {}
        /** Le tunnel ouvert est mort. */
        fun mort(tunnel: TunnelWebRtc)
        /** Aucun tunnel ouvert. */
        fun echec(code: CodeErreur)
    }

    class Limites(val reponseMs: Long, val ouvertureMs: Long)

    private val essai = nouvelId()
    private val offre = message("offre")
    private val candidats = mutableListOf<JSONObject>()
    /** Candidats du laptop arrivés avant sa réponse. */
    private val enAttente = mutableListOf<JSONObject>()
    private var repondu = false
    private var ouvert = false
    private var termine = false
    private val minuteurs = mutableListOf<ScheduledFuture<*>>()

    private val tunnel: TunnelWebRtc = TunnelWebRtc(contexte, fil, canal, certificat, object : TunnelWebRtc.Suite {
        override fun offre(sdp: String) {
            offre.put("sdp", sdp)
            minuteurs += fil.scheduleWithFixedDelay({ envoyer() }, 0, 3, TimeUnit.SECONDS)
        }
        override fun candidat(candidat: String, mid: String) {
            candidats += message("candidat").put("candidat", candidat).put("mid", mid).also { if (offre.has("sdp")) rdv.envoyer(it) }
        }
        override fun ouvert() {
            ouvert = true
            arreterMinuteurs()
            suite.ouvert(tunnel)
        }
        override fun message(octets: ByteArray) = suite.message(tunnel, octets)
        override fun faible() { if (ouvert) suite.faible(tunnel) }
        override fun mort() { if (ouvert) suite.mort(tunnel) else echouer(CodeErreur.p2p_bloque) }
    })

    init {
        minuteurs += fil.schedule({ if (!rdv.pret) echouer(reseau.panneRendezvous()) }, 10, TimeUnit.SECONDS)
        minuteurs += fil.schedule({ if (!repondu) echouer(if (rdv.pret) CodeErreur.laptop_injoignable else reseau.panneRendezvous()) }, limites.reponseMs, TimeUnit.MILLISECONDS)
    }

    private fun message(type: String) = JSONObject().put("id", nouvelId()).put("essai", essai).put("type", type)

    /** MQTT peut perdre un message : tout est répété, avec les mêmes `id`, jusqu'à l'ouverture. */
    fun envoyer() {
        if (termine || ouvert || !offre.has("sdp")) return
        if (!repondu) rdv.envoyer(offre)
        candidats.forEach { rdv.envoyer(it) }
    }

    fun recevoir(m: JSONObject) {
        if (termine || ouvert || m.optString("essai") != essai) return
        when (m.optString("type")) {
            "reponse" -> if (!repondu) repondre(m.optString("sdp"))
            "candidat" -> if (repondu) ajouter(m) else enAttente += m
            "refus" -> echouer(
                when (m.optString("raison")) {
                    "revoque" -> CodeErreur.acces_retire
                    "deja_utilise" -> CodeErreur.qr_deja_utilise
                    "expire" -> CodeErreur.qr_expire
                    "version" -> CodeErreur.version
                    else -> CodeErreur.refuse
                },
            )
        }
    }

    private fun repondre(sdp: String) {
        // WebRTC exige ensuite ce même certificat pendant la connexion.
        if (certLaptop != null && !certificatAttendu(sdp, certLaptop)) return echouer(CodeErreur.mauvais_laptop)
        repondu = true
        tunnel.repondre(sdp)
        enAttente.forEach { ajouter(it) }
        minuteurs += fil.schedule({ echouer(CodeErreur.p2p_bloque) }, limites.ouvertureMs, TimeUnit.MILLISECONDS)
    }

    private fun ajouter(m: JSONObject) {
        // node-datachannel ajoute « a= » au début, contrairement à WebRTC.
        tunnel.ajouterCandidat(m.optString("candidat").removePrefix("a="), m.optString("mid"))
    }

    private fun echouer(code: CodeErreur) {
        if (termine || ouvert) return
        annuler()
        suite.echec(code)
    }

    /** Abandonne la tentative. Un tunnel déjà ouvert n'est pas touché. */
    fun annuler() {
        termine = true
        arreterMinuteurs()
        if (!ouvert) tunnel.fermer()
    }

    private fun arreterMinuteurs() {
        minuteurs.forEach { it.cancel(false) }
        minuteurs.clear()
    }

    companion object {
        fun certificatAttendu(sdp: String, attendu: ByteArray): Boolean {
            val empreintes = sdp.lines().filter { it.startsWith("a=fingerprint:") }.map { it.removePrefix("a=fingerprint:").trim() }
            val bonne = "sha-256 " + attendu.joinToString(":") { "%02X".format(it) }
            return empreintes.isNotEmpty() && empreintes.all { it.equals(bonne, ignoreCase = true) }
        }
    }
}
