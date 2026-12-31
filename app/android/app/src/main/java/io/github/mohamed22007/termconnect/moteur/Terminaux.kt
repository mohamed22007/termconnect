package io.github.mohamed22007.termconnect.moteur

import com.jcraft.jsch.ChannelExec
import java.io.InputStream
import java.io.OutputStream
import java.util.Base64
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import org.json.JSONObject

/** Terminaux partagés, par les commandes `termconnect` du laptop (PROTOCOLE.md, section 5). Vit autant que la connexion. */
class Terminaux(
    private val connexion: Connexion,
    private val bassin: ExecutorService,
    private val emettre: (String, JSONObject) -> Unit,
    /** Un terminal a écrit ou reçu quelque chose. */
    private val surActivite: () -> Unit,
) {
    private val premiere = CompletableFuture<Unit>()
    @Volatile private var liste = ""
    private val canaux = ConcurrentHashMap<String, Canal>()

    fun demarrer() = bassin.execute {
        connexion.pourChaqueSession { ssh ->
            ssh.lignes("termconnect list --json --suivre") { ligne ->
                // Sans changement, la commande répète la même ligne toutes les 30 secondes.
                if (ligne != liste) {
                    val o = JSONObject(ligne)
                    liste = ligne
                    emettre("terminaux", o)
                    premiere.complete(Unit)
                }
            }
        }
    }

    fun lister(): JSONObject {
        try {
            premiere.get(20, TimeUnit.SECONDS)
        } catch (_: TimeoutException) {
            throw Erreur(CodeErreur.interne)
        }
        return JSONObject(liste)
    }

    fun creer(ssh: Ssh) = JSONObject(ssh.executer("termconnect _nouveau"))

    fun historique(ssh: Ssh, id: String): JSONObject {
        val reponse = ssh.executer("termconnect _historique ${citer(id)}")
        // Vide : le programme du laptop ne connaît pas cette commande, ou le terminal vient de se fermer.
        if (reponse.isBlank()) throw Erreur(if (ssh.meurt()) CodeErreur.non_connecte else CodeErreur.version)
        return JSONObject(reponse)
    }

    fun fermer(ssh: Ssh, id: String, forcer: Boolean) {
        val r = JSONObject(ssh.executer("termconnect _fermer ${citer(id)}" + if (forcer) " --forcer" else ""))
        if (!r.getBoolean("ferme")) {
            throw Erreur(CodeErreur.commande_en_cours, JSONObject().put("commande", r.optString("commande")))
        }
    }

    /** Appeler [demarrerCanal] une fois la réponse envoyée à l'écran. */
    fun ouvrir(id: String, colonnes: Int, lignes: Int): String =
        nouvelId().also { canaux[it] = Canal(it, id, colonnes, lignes) }

    fun demarrerCanal(canal: String) = bassin.execute { canaux[canal]?.lire() }

    fun ecrire(canal: String, octets: ByteArray) {
        surActivite()
        trouver(canal).ecrire(octets)
    }

    fun redimensionner(canal: String, colonnes: Int, lignes: Int) = trouver(canal).redimensionner(colonnes, lignes)

    fun detacher(canal: String) {
        canaux.remove(canal)?.detacher()
    }

    /** App verrouillée : la page ne reçoit plus rien. tmux réaffiche tout à la prochaine ouverture. */
    fun detacherTout() = canaux.keys.forEach { detacher(it) }

    private fun trouver(canal: String) = canaux[canal] ?: throw Erreur(CodeErreur.terminal_ferme)

    private inner class Canal(val id: String, val terminal: String, var colonnes: Int, var lignes: Int) {
        @Volatile private var exec: ChannelExec? = null
        @Volatile private var clavier: OutputStream? = null
        @Volatile private var detache = false

        fun lire() {
            var ferme = false
            while (!detache && !ferme) {
                val ssh = connexion.attendreSsh() ?: break
                // Si la session SSH a été refaite, tmux réaffiche tout le terminal.
                ferme = runCatching { lire(ssh) }.getOrDefault(false)
                if (!ferme && !detache) Thread.sleep(500)
            }
            exec = null
            if (canaux.remove(id) != null) {
                val raison = if (ferme) CodeErreur.terminal_ferme else CodeErreur.non_connecte
                emettre("canalFerme", JSONObject().put("canal", id).put("raison", raison.name))
            }
        }

        /** true si le terminal est fermé, false si la session SSH est morte. */
        private fun lire(ssh: Ssh): Boolean {
            lateinit var sortie: InputStream
            clavier = null
            val canal = ssh.ouvrir<ChannelExec>("exec") {
                it.setCommand("termconnect _attacher ${citer(terminal)}")
                it.setPtyType("xterm-256color", colonnes, lignes, 0, 0)
                it.setPty(true)
                sortie = it.inputStream
            }
            try {
                exec = canal
                // L'écran a pu changer de taille pendant l'ouverture.
                canal.setPtySize(colonnes, lignes, 0, 0)
                clavier = canal.outputStream
                if (detache) return false
                val tampon = ByteArray(32 * 1024)
                while (true) {
                    val n = sortie.read(tampon)
                    if (n < 0) break
                    surActivite()
                    val donnees = Base64.getEncoder().encodeToString(tampon.copyOf(n))
                    if (!detache) emettre("sortie", JSONObject().put("canal", id).put("donnees", donnees))
                    // Laisse les petits morceaux se regrouper : moins d'événements vers la page.
                    if (n > 1024) Thread.sleep(10)
                }
            } finally {
                canal.disconnect()
            }
            return !ssh.meurt()
        }

        fun ecrire(octets: ByteArray) {
            // Le canal s'ouvre peut-être encore.
            repeat(60) { if (clavier == null && !detache) Thread.sleep(50) }
            try {
                clavier!!.run { write(octets); flush() }
            } catch (_: Exception) {
                throw Erreur(CodeErreur.non_connecte)
            }
        }

        fun redimensionner(c: Int, l: Int) {
            colonnes = c
            lignes = l
            exec?.setPtySize(c, l, 0, 0)
        }

        fun detacher() {
            detache = true
            // Prévenir le laptop peut attendre, pendant une coupure.
            bassin.execute { exec?.disconnect() }
        }
    }
}
