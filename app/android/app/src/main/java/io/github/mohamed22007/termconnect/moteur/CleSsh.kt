package io.github.mohamed22007.termconnect.moteur

import com.jcraft.jsch.Identity
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.util.Base64
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer

/** Clé SSH du téléphone. `graine` : les 32 octets secrets. */
class CleSsh(graine: ByteArray) : Identity {
    private val privee = Ed25519PrivateKeyParameters(graine)

    /** Ligne pour authorized_keys, sans commentaire. */
    val ligne get() = "$TYPE ${Base64.getEncoder().encodeToString(publicKeyBlob)}"

    override fun getPublicKeyBlob() = champs(TYPE.toByteArray(), privee.generatePublicKey().encoded)

    override fun getSignature(donnees: ByteArray): ByteArray {
        val signature = Ed25519Signer().run { init(true, privee); update(donnees, 0, donnees.size); generateSignature() }
        return champs(TYPE.toByteArray(), signature)
    }

    override fun getAlgName() = TYPE
    override fun getName() = "termconnect"
    override fun isEncrypted() = false
    override fun setPassphrase(phrase: ByteArray?) = true
    override fun clear() {}

    companion object {
        const val TYPE = "ssh-ed25519"

        /** Format SSH : chaque champ est précédé de sa taille. */
        private fun champs(vararg valeurs: ByteArray): ByteArray = ByteArrayOutputStream().also { sortie ->
            DataOutputStream(sortie).run { valeurs.forEach { writeInt(it.size); write(it) } }
        }.toByteArray()
    }
}
