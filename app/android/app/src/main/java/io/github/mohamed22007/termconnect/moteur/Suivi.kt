package io.github.mohamed22007.termconnect.moteur

import com.jcraft.jsch.ChannelExec
import java.io.OutputStream
import java.util.concurrent.ExecutorService
import org.json.JSONObject

/** Canal permanent `termconnect _suivi`, pour annoncer les fichiers dans les deux sens (AD-18, AD-19). */
class Suivi(
    private val connexion: Connexion,
    private val telephone: String,
    private val bassin: ExecutorService,
    private val surMessage: (JSONObject) -> Unit,
) {
    private val verrou = Object()
    private var ouvertPour: Ssh? = null
    private var sortie: OutputStream? = null
    /** Annonces à redire à chaque nouvelle session : la première a pu se perdre. */
    private val aRedire = LinkedHashMap<String, MutableList<String>>()

    fun demarrer() = bassin.execute {
        connexion.pourChaqueSession { ssh ->
            ssh.lignes("termconnect _suivi ${citer(telephone)}", { canal ->
                synchronized(verrou) {
                    sortie = canal.outputStream
                    ouvertPour = ssh
                    aRedire.values.flatten().forEach { ecrire(it) }
                    verrou.notifyAll()
                }
            }) { surMessage(JSONObject(it)) }
            synchronized(verrou) { sortie = null; ouvertPour = null }
        }
    }

    /** Annonce tout de suite, puis après chaque reconnexion jusqu'à [oublier]. */
    fun annoncer(id: String, m: JSONObject) = synchronized(verrou) {
        aRedire.getOrPut(id) { mutableListOf() }.add(m.toString())
        ecrire(m.toString())
    }

    fun oublier(id: String) = synchronized(verrou) { aRedire.remove(id) }

    fun dire(m: JSONObject) = synchronized(verrou) { ecrire(m.toString()) }

    /** Attend que le laptop écoute dans cette session. */
    fun attendre(ssh: Ssh): Boolean = synchronized(verrou) {
        val fin = System.nanoTime() + 20_000_000_000
        while (ouvertPour !== ssh && ssh.vivante && System.nanoTime() < fin) verrou.wait(500)
        ouvertPour === ssh
    }

    private fun ecrire(ligne: String) {
        // Un canal mort sera remplacé : l'annonce est alors redite.
        runCatching { sortie?.run { write((ligne + "\n").toByteArray()); flush() } }
    }
}
