package io.github.mohamed22007.termconnect.moteur

import android.content.Context
import android.os.Build
import android.provider.Settings
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import org.json.JSONObject

/** Ajout du laptop (PROTOCOLE.md, section 3). Tout se passe sur `fil`. */
class Appairage(
    private val contexte: Context,
    private val fil: ScheduledExecutorService,
    private val reseau: Reseau,
    private val qr: QrCode,
    private val identite: Identite,
    private val suite: Suite,
) {
    /** Le laptop réserve le QR code au premier certificat et à la première clé : les garder pour réessayer. */
    class Identite(contexte: Context, val secretQr: ByteArray) {
        val certificat = TunnelWebRtc.nouveauCertificat(contexte)
        val graine = aleatoire(32)
    }

    interface Suite {
        fun code(code: String)
        /** Écrire sur le disque avant de revenir : le laptop activera l'accès juste après. */
        fun enregistrer(secrets: Secrets)
        fun ajoute(secrets: Secrets)
        /** Enregistré, mais la dernière confirmation du laptop s'est perdue. */
        fun aVerifier(secrets: Secrets)
        fun erreur(code: CodeErreur)
    }

    private val rdv = Rendezvous(qr.rdv, qr.secret, fil, { essai?.envoyer() }) { essai?.recevoir(it) }
    private var essai: Essai? = null
    private var tunnel: TunnelWebRtc? = null
    private var essaisRestants = 3
    private var secrets: Secrets? = null
    private var fini = false
    private val expire get() = System.currentTimeMillis() / 1000 > qr.fin

    fun demarrer() {
        if (!reseau.present) return echouer(CodeErreur.pas_internet)
        rdv.ouvrir()
        essayer()
        // Le laptop attend 2 minutes la réponse, puis 30 secondes l'enregistrement.
        fil.schedule({ perdu(CodeErreur.laptop_injoignable) }, 4, TimeUnit.MINUTES)
    }

    fun arreter() {
        if (fini) return
        fini = true
        essai?.annuler()
        tunnel?.fermer()
        rdv.fermer()
    }

    private fun essayer() {
        essaisRestants--
        // Le laptop décide de l'expiration. L'heure du téléphone sert seulement à attendre moins longtemps.
        val limites = Essai.Limites(if (expire) 10_000 else 30_000, 30_000)
        essai = Essai(contexte, fil, reseau, rdv, "appairage", limites, identite.certificat, qr.cert, object : Essai.Suite {
            override fun ouvert(tunnel: TunnelWebRtc) {
                this@Appairage.tunnel = tunnel
                tunnel.envoyerTexte(
                    JSONObject().put("type", "demande").put("nom", nomTelephone()).put("cle", CleSsh(identite.graine).ligne).toString(),
                )
            }
            override fun message(tunnel: TunnelWebRtc, octets: ByteArray) {
                if (!fini) runCatching { JSONObject(String(octets)) }.getOrNull()?.let { recevoir(tunnel, it) }
            }
            override fun mort(tunnel: TunnelWebRtc) {
                if (!fini && secrets == null && essaisRestants > 0) essayer() else perdu(CodeErreur.p2p_bloque)
            }
            override fun echec(code: CodeErreur) =
                echouer(if (code == CodeErreur.laptop_injoignable && expire) CodeErreur.qr_expire else code)
        })
    }

    private fun recevoir(tunnel: TunnelWebRtc, m: JSONObject) {
        when (m.optString("type")) {
            "code" -> suite.code(m.optString("code"))
            "accepte" -> {
                val s = Secrets(
                    identite.graine.copyOf(), deB64(m.getString("secret")), m.getString("telephone"), m.getString("utilisateur"),
                    m.getString("laptop"), qr.ssh, qr.rdv,
                )
                try {
                    suite.enregistrer(s)
                } catch (_: Exception) {
                    return echouer(CodeErreur.interne)
                }
                secrets = s
                tunnel.envoyerTexte("""{"type":"enregistre"}""")
            }
            "refuse" -> echouer(if (m.optString("raison") == "expire") CodeErreur.qr_expire else CodeErreur.refuse)
            "actif" -> secrets?.let { terminer { suite.ajoute(it) } }
        }
    }

    private fun perdu(code: CodeErreur) = terminer { secrets?.let { suite.aVerifier(it) } ?: suite.erreur(code) }

    private fun echouer(code: CodeErreur) = terminer { suite.erreur(code) }

    private fun terminer(annonce: () -> Unit) {
        if (fini) return
        arreter()
        annonce()
    }

    private fun nomTelephone() =
        (Settings.Global.getString(contexte.contentResolver, Settings.Global.DEVICE_NAME) ?: Build.MODEL).take(40)
}
