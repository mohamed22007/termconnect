package io.github.mohamed22007.termconnect.moteur

import java.io.File
import java.util.Base64
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/** La vraie session SSH de l'app, dans un vrai lien, contre un vrai `sshd` lancé pour l'essai avec ses propres clés. */
class SshTest {
    private val minuteur = Executors.newScheduledThreadPool(1)
    private val dossier = File.createTempFile("tc-ssh", "").apply { delete(); mkdir() }
    private val journal = File(dossier, "journal")
    private val graine = aleatoire(32)
    private lateinit var sshd: Process
    private lateinit var lien: Lien
    /** Le laptop ne répond plus, sans que le tunnel soit mort. */
    @Volatile private var muet = false

    @Before fun demarrer() {
        assumeTrue("sshd absent", File("/usr/sbin/sshd").canExecute())
        val cle = File(dossier, "cle")
        assertEquals(0, ProcessBuilder("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", cle.path).start().waitFor())
        File(dossier, "acces").writeText(CleSsh(graine).ligne + "\n")
        File(dossier, "config").writeText(
            "HostKey $cle\nAuthorizedKeysFile ${File(dossier, "acces")}\nPasswordAuthentication no\nUsePAM no\nStrictModes no\nPidFile none\nLogLevel DEBUG3\n",
        )
        sshd = ProcessBuilder("/usr/sbin/sshd", "-i", "-f", File(dossier, "config").path, "-E", journal.path).start()
        val ouvert = CompletableFuture<Unit>()
        lien = Lien("tel", 300, minuteur, { System.nanoTime() / 1_000_000 }, object : Lien.Suite {
            override fun ouvert() { ouvert.complete(Unit) }
            override fun coupe() {}
            override fun fini(raison: String) {}
        })
        val tunnel = object : Tunnel {
            override fun envoyer(octets: ByteArray): Boolean {
                minuteur.execute {
                    when (octets[0].toInt()) {
                        Trame.BONJOUR -> repondre(Trame.json(Trame.BONJOUR, JSONObject().put("version", 1).put("recu", 0)))
                        Trame.DONNEES -> runCatching {
                            sshd.outputStream.run { write(octets, 9, octets.size - 9); flush() }
                            repondre(Trame.recu(Trame.lirePosition(octets) + octets.size - 9))
                        }
                    }
                }
                return true
            }
            override fun fermer() {}
            fun repondre(trame: ByteArray) = lien.recevoir(this, trame)
        }
        lien.essayer(tunnel)
        ouvert.get(5, TimeUnit.SECONDS)
        thread(isDaemon = true) {
            val tampon = ByteArray(Trame.DONNEES_MAX)
            var position = 0L
            while (true) {
                val n = runCatching { sshd.inputStream.read(tampon) }.getOrDefault(-1)
                if (n < 0) break
                if (!muet) tunnel.repondre(Trame.donnees(position, tampon.copyOf(n)))
                position += n
            }
        }
    }

    @After fun arreter() {
        if (this::sshd.isInitialized) sshd.destroyForcibly().waitFor()
        minuteur.shutdownNow()
        dossier.deleteRecursively()
    }

    private fun empreinteSshd() = sha256(Base64.getDecoder().decode(File(dossier, "cle.pub").readText().split(" ")[1]))

    private fun ssh(empreinte: ByteArray) =
        Ssh(lien, Secrets(graine, ByteArray(32), "tel", System.getProperty("user.name")!!, "laptop", empreinte, emptyList())) {}

    @Test(timeout = 30_000) fun `la bonne cle du laptop est acceptee`() {
        val ssh = ssh(empreinteSshd())
        ssh.connecter()
        assertEquals("oui\n", ssh.executer("echo oui"))
        // Témoin de l'essai suivant : ces mots sont bien dans le journal quand la clé du téléphone sert.
        assertTrue(journal.readText().contains("userauth-request"))
    }

    @Test(timeout = 30_000) fun `une autre cle du laptop coupe avant toute utilisation de la cle du telephone`() {
        try {
            ssh(aleatoire(32)).connecter()
            throw AssertionError("connecté à un autre laptop")
        } catch (e: Erreur) {
            assertEquals(CodeErreur.mauvais_laptop, e.code)
        }
        sshd.waitFor(5, TimeUnit.SECONDS)
        assertTrue(journal.readText().contains("KEXINIT"))
        assertFalse(journal.readText().contains("userauth"))
    }

    @Test(timeout = 30_000) fun `la fin du lien libere un canal en cours d'ouverture`() {
        val ssh = ssh(empreinteSshd())
        ssh.connecter()
        muet = true
        val travail = CompletableFuture.supplyAsync { ssh.executer("echo oui") }
        Thread.sleep(500)
        assertFalse(travail.isDone)
        lien.fermer("utilisateur")
        try { travail.get(5, TimeUnit.SECONDS); throw AssertionError() } catch (_: ExecutionException) {}
    }
}
