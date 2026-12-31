package io.github.mohamed22007.termconnect.moteur

import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.os.SystemClock
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.spec.MGF1ParameterSpec
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.PSource
import org.json.JSONArray
import org.json.JSONObject

/** Ce que le téléphone garde d'un appairage. */
class Secrets(
    val cle: ByteArray, val secret: ByteArray, val telephone: String, val utilisateur: String,
    val laptop: String, val ssh: ByteArray, val rdv: List<ServeurRdv>,
) {
    fun json() = JSONObject().put("cle", b64(cle)).put("secret", b64(secret)).put("telephone", telephone)
        .put("utilisateur", utilisateur).put("laptop", laptop).put("ssh", b64(ssh))
        .put("rdv", JSONArray(rdv.map { it.json() }))

    fun effacer() {
        cle.fill(0)
        secret.fill(0)
    }

    companion object {
        fun lire(o: JSONObject) = Secrets(
            deB64(o.getString("cle")), deB64(o.getString("secret")), o.getString("telephone"), o.getString("utilisateur"),
            o.getString("laptop"), deB64(o.getString("ssh")),
            o.getJSONArray("rdv").let { rdv -> List(rdv.length()) { ServeurRdv.lire(rdv.getJSONObject(it)) } },
        )
    }
}

/**
 * Fichier chiffré avec l'appairage. Sa clé est tirée au hasard, puis enveloppée deux fois :
 * par le code de l'app (avec une clé Keystore), et par une clé Keystore liée à l'empreinte.
 */
class Coffre(private val contexte: Context) {
    private val fichier = AtomicFile(File(contexte.noBackupFilesDir, "coffre.json"))
    private val donnees = runCatching { JSONObject(String(fichier.readFully())) }.getOrDefault(JSONObject())

    /** Présente seulement quand le coffre est ouvert. */
    private var cle: ByteArray? = null

    val codeCree @Synchronized get() = donnees.has("parCode")
    val empreinteActive @Synchronized get() = donnees.has("parEmpreinte")
    /** Lisible coffre fermé : ce n'est pas un secret. */
    val laptop: String? @Synchronized get() = donnees.optString("laptop").ifEmpty { null }
    val empreintePossible get() = contexte.getSystemService(BiometricManager::class.java)
        .canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS

    var delai: Int
        @Synchronized get() = donnees.optInt("delai", 300)
        @Synchronized set(valeur) { donnees.put("delai", valeur); ecrire() }

    /** Premier code, ou nouveau code si le coffre est ouvert. */
    @Synchronized fun creerCode(code: String, empreinte: Boolean) {
        if (!Regex("[0-9]{6,}").matches(code)) throw Erreur(CodeErreur.mauvais_code)
        if (codeCree && cle == null) throw Erreur(CodeErreur.verrouille)
        if (empreinte && !empreintePossible) throw Erreur(CodeErreur.empreinte_indisponible)
        val neuve = cle ?: aleatoire(32)
        creerCleCode()
        val sel = aleatoire(16)
        donnees.put("sel", b64(sel)).put("parCode", b64(sceller(cleDuCode(code, sel), neuve, LIEES)))
        donnees.put("empreinte", empreinte)
        donnees.remove("parEmpreinte")
        if (empreinte) envelopperEmpreinte(neuve)
        oublierEchecs()
        ecrire()
        cle = neuve
    }

    @Synchronized fun ouvrirAvecCode(code: String) {
        if (!codeCree) throw Erreur(CodeErreur.mauvais_code)
        attenteRestante().let { if (it > 0) throw attendre(it) }
        // Compté avant de vérifier : couper l'app ne donne pas un essai gratuit.
        val echecs = donnees.optInt("echecs") + 1
        donnees.put("echecs", echecs)
        if (echecs >= 5) {
            donnees.put("attente", ATTENTE_MS shl minOf(echecs - 5, 12))
                .put("depuis", SystemClock.elapsedRealtime()).put("demarrage", demarrage())
        }
        ecrire()
        cle = try {
            desceller(cleDuCode(code, deB64(donnees.getString("sel"))), deB64(donnees.getString("parCode")), LIEES)
        } catch (_: AEADBadTagException) {
            throw if (echecs >= 5) attendre(attenteRestante()) else Erreur(CodeErreur.mauvais_code)
        }
        oublierEchecs()
        // Une empreinte ajoutée au téléphone a annulé l'ancienne clé : en refaire une.
        if (donnees.optBoolean("empreinte") && !empreinteActive && empreintePossible) envelopperEmpreinte(cle!!)
        ecrire()
    }

    /** À débloquer par l'empreinte, puis à donner à [ouvrirAvecEmpreinte]. */
    @Synchronized fun chiffreEmpreinte(): Cipher {
        if (!empreinteActive || !empreintePossible) throw Erreur(CodeErreur.empreinte_indisponible)
        return try {
            Cipher.getInstance(RSA).apply { init(Cipher.DECRYPT_MODE, magasin().getKey(CLE_EMPREINTE, null) as PrivateKey, OAEP) }
        } catch (_: Exception) {
            // Clé annulée par Android : le code est demandé, puis la clé est refaite.
            donnees.remove("parEmpreinte")
            ecrire()
            throw Erreur(CodeErreur.empreinte_indisponible)
        }
    }

    @Synchronized fun ouvrirAvecEmpreinte(debloque: Cipher) {
        cle = debloque.doFinal(deB64(donnees.getString("parEmpreinte")))
        oublierEchecs()
        ecrire()
    }

    /** null si aucun appairage. */
    @Synchronized fun secrets(): Secrets? {
        val cle = cle ?: throw Erreur(CodeErreur.verrouille)
        if (!donnees.has("contenu")) return null
        return Secrets.lire(JSONObject(String(desceller(cle, deB64(donnees.getString("contenu")), LIEES))))
    }

    @Synchronized fun enregistrer(secrets: Secrets) {
        val cle = cle ?: throw Erreur(CodeErreur.verrouille)
        donnees.put("contenu", b64(sceller(cle, secrets.json().toString().toByteArray(), LIEES))).put("laptop", secrets.laptop)
        ecrire()
    }

    @Synchronized fun oublierAppairage() {
        donnees.remove("contenu")
        donnees.remove("laptop")
        ecrire()
    }

    @Synchronized fun toutEffacer() {
        fermer()
        donnees.keys().asSequence().toList().forEach { donnees.remove(it) }
        fichier.delete()
        magasin().run { deleteEntry(CLE_CODE); deleteEntry(CLE_EMPREINTE) }
    }

    @Synchronized fun fermer() {
        cle?.fill(0)
        cle = null
    }

    private fun ecrire() {
        val flux = fichier.startWrite()
        flux.write(donnees.toString().toByteArray())
        fichier.finishWrite(flux)
    }

    private fun oublierEchecs() = listOf("echecs", "attente", "depuis", "demarrage").forEach { donnees.remove(it) }

    private fun demarrage() = Settings.Global.getInt(contexte.contentResolver, Settings.Global.BOOT_COUNT, 0)

    private fun attenteRestante(): Long {
        val attente = donnees.optLong("attente")
        if (attente == 0L) return 0
        if (donnees.optInt("demarrage") != demarrage()) {
            // Téléphone redémarré : son horloge est repartie de zéro, l'attente aussi.
            donnees.put("depuis", SystemClock.elapsedRealtime()).put("demarrage", demarrage())
            ecrire()
        }
        return maxOf(0, donnees.getLong("depuis") + attente - SystemClock.elapsedRealtime())
    }

    private fun attendre(ms: Long) = Erreur(CodeErreur.attendre, JSONObject().put("secondes", (ms + 999) / 1000))

    /** Le code seul ne suffit pas : la clé Keystore ne sort jamais du téléphone. */
    private fun cleDuCode(code: String, sel: ByteArray): ByteArray {
        val derive = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
            .generateSecret(PBEKeySpec(code.toCharArray(), sel, 600_000, 256)).encoded
        return Mac.getInstance("HmacSHA256").run { init(magasin().getKey(CLE_CODE, null)); doFinal(derive) }
    }

    private fun creerCleCode() {
        if (magasin().containsAlias(CLE_CODE)) return
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_HMAC_SHA256, KEYSTORE).run {
            init(KeyGenParameterSpec.Builder(CLE_CODE, KeyProperties.PURPOSE_SIGN).build())
            generateKey()
        }
    }

    /** Clé RSA : envelopper se fait sans poser le doigt, ouvrir le demande. */
    private fun envelopperEmpreinte(aEnvelopper: ByteArray) {
        val publique = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, KEYSTORE).run {
            initialize(
                KeyGenParameterSpec.Builder(CLE_EMPREINTE, KeyProperties.PURPOSE_DECRYPT)
                    .setKeySize(2048)
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_OAEP)
                    .setUserAuthenticationRequired(true)
                    .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
                    .setInvalidatedByBiometricEnrollment(true)
                    .build(),
            )
            generateKeyPair().public
        }
        val enveloppe = Cipher.getInstance(RSA).run { init(Cipher.ENCRYPT_MODE, publique, OAEP); doFinal(aEnvelopper) }
        donnees.put("parEmpreinte", b64(enveloppe))
    }

    private fun magasin() = KeyStore.getInstance(KEYSTORE).apply { load(null) }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val CLE_CODE = "code"
        const val CLE_EMPREINTE = "empreinte"
        const val RSA = "RSA/ECB/OAEPWithSHA-256AndMGF1Padding"
        /** Keystore accepte seulement SHA-1 pour MGF1, sauf réglage récent. */
        val OAEP = OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA1, PSource.PSpecified.DEFAULT)
        val LIEES = "termconnect/coffre/1".toByteArray()
        const val ATTENTE_MS = 30_000L
    }
}
