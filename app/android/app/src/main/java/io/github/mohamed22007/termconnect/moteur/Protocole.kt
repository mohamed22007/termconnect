package io.github.mohamed22007.termconnect.moteur

import java.nio.ByteBuffer
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.json.JSONException
import org.json.JSONObject

/** Mêmes noms que `CodeErreur` dans app/src/moteur.ts. */
@Suppress("EnumEntryName")
enum class CodeErreur {
    pas_internet, laptop_injoignable, p2p_bloque, rendezvous_panne, mauvais_laptop,
    acces_retire, pas_term_connect, version, qr_expire, qr_deja_utilise, refuse,
    non_connecte, verrouille, mauvais_code, attendre, empreinte_indisponible, annule,
    terminal_ferme, commande_en_cours, acces_refuse, introuvable, plus_de_place,
    transfert_interrompu, interne,
}

class Erreur(val code: CodeErreur, val donnees: JSONObject? = null) : Exception(code.name)

fun b64(octets: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(octets)
fun deB64(texte: String): ByteArray = Base64.getUrlDecoder().decode(texte)
fun aleatoire(n: Int) = ByteArray(n).also { SecureRandom().nextBytes(it) }
fun nouvelId() = b64(aleatoire(16))
fun sha256(octets: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(octets)
fun hmac(cle: ByteArray, donnees: ByteArray): ByteArray =
    Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(cle, "HmacSHA256")); doFinal(donnees) }

/** HKDF-SHA256 sans sel, 32 octets au plus : un seul bloc suffit. */
fun hkdf(secret: ByteArray, etiquette: String, longueur: Int): ByteArray =
    hmac(hmac(ByteArray(32), secret), etiquette.toByteArray() + 1).copyOf(longueur)

/** AES-256-GCM. Le résultat commence par le nonce. */
fun sceller(cle: ByteArray, clair: ByteArray, liees: ByteArray, nonce: ByteArray = aleatoire(12)): ByteArray =
    nonce + aes(Cipher.ENCRYPT_MODE, cle, nonce, liees).doFinal(clair)

fun desceller(cle: ByteArray, scelle: ByteArray, liees: ByteArray): ByteArray =
    aes(Cipher.DECRYPT_MODE, cle, scelle.copyOf(12), liees).doFinal(scelle, 12, scelle.size - 12)

private fun aes(mode: Int, cle: ByteArray, nonce: ByteArray, liees: ByteArray) =
    Cipher.getInstance("AES/GCM/NoPadding").apply {
        init(mode, SecretKeySpec(cle, "AES"), GCMParameterSpec(128, nonce))
        updateAAD(liees)
    }

/** Un sens du rendez-vous : son sujet MQTT et sa clé. */
class Sens(secret: ByteArray, nom: String) {
    val cle = hkdf(secret, "tc1/cle/$nom", 32)
    val sujet = hkdf(secret, "tc1/sujet/$nom", 16).joinToString("") { "%02x".format(it) }
    private val liees = "tc1|$sujet".toByteArray()

    fun chiffrer(message: String, nonce: ByteArray = aleatoire(12)): ByteArray =
        byteArrayOf(1) + sceller(cle, message.toByteArray(), liees, nonce)

    /** null si le message est illisible. */
    fun dechiffrer(octets: ByteArray): JSONObject? = try {
        if (octets.size > ENVELOPPE_MAX || octets[0].toInt() != 1) null
        else JSONObject(String(desceller(cle, octets.copyOfRange(1, octets.size), liees)))
    } catch (_: Exception) {
        null
    }

    companion object {
        const val VERS_LAPTOP = "vers-laptop"
        const val VERS_TELEPHONE = "vers-telephone"
        const val ENVELOPPE_MAX = 16 * 1024
    }
}

class ServeurRdv(val url: String, val utilisateur: String?, val motdepasse: String?) {
    fun json() = JSONObject().put("url", url).putOpt("utilisateur", utilisateur).putOpt("motdepasse", motdepasse)

    companion object {
        fun lire(o: JSONObject): ServeurRdv {
            val url = o.getString("url")
            require(url.startsWith("wss://"))
            return ServeurRdv(url, o.optString("utilisateur").ifEmpty { null }, o.optString("motdepasse").ifEmpty { null })
        }
    }
}

class QrCode(
    val laptop: String, val secret: ByteArray, val cert: ByteArray, val ssh: ByteArray,
    val fin: Long, val rdv: List<ServeurRdv>,
) {
    companion object {
        fun lire(texte: String): QrCode {
            if (!texte.startsWith("TC1:")) {
                throw Erreur(if (Regex("^TC\\d+:").containsMatchIn(texte)) CodeErreur.version else CodeErreur.pas_term_connect)
            }
            try {
                val o = JSONObject(texte.substring(4))
                val rdv = o.getJSONArray("rdv")
                require(rdv.length() > 0)
                fun octets(champ: String) = deB64(o.getString(champ)).also { require(it.size == 32) }
                return QrCode(
                    o.getString("laptop"), octets("secret"), octets("cert"), octets("ssh"), o.getLong("fin"),
                    List(rdv.length()) { ServeurRdv.lire(rdv.getJSONObject(it)) },
                )
            } catch (_: JSONException) {
            } catch (_: IllegalArgumentException) {
            }
            throw Erreur(CodeErreur.pas_term_connect)
        }
    }
}

/** Trames du canal `lien`. */
object Trame {
    const val BONJOUR = 1
    const val DONNEES = 2
    const val RECU = 3
    const val PING = 4
    const val PONG = 5
    const val REGLAGE = 6
    const val FIN = 7
    const val TAILLE_MAX = 16 * 1024
    const val DONNEES_MAX = TAILLE_MAX - 9

    fun json(type: Int, o: JSONObject) = byteArrayOf(type.toByte()) + o.toString().toByteArray()
    fun simple(type: Int) = byteArrayOf(type.toByte())
    fun recu(position: Long): ByteArray = ByteBuffer.allocate(9).put(RECU.toByte()).putLong(position).array()
    fun donnees(position: Long, octets: ByteArray, debut: Int = 0): ByteArray =
        ByteBuffer.allocate(9 + octets.size - debut).put(DONNEES.toByte()).putLong(position)
            .put(octets, debut, octets.size - debut).array()

    fun lireJson(trame: ByteArray) = JSONObject(String(trame, 1, trame.size - 1))
    fun lirePosition(trame: ByteArray) = ByteBuffer.wrap(trame, 1, 8).long
}
