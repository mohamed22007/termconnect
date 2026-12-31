package io.github.mohamed22007.termconnect.moteur

import com.jcraft.jsch.Channel
import com.jcraft.jsch.ChannelExec
import com.jcraft.jsch.ChannelSftp
import com.jcraft.jsch.HostKey
import com.jcraft.jsch.HostKeyRepository
import com.jcraft.jsch.JSch
import com.jcraft.jsch.Proxy
import com.jcraft.jsch.Session
import com.jcraft.jsch.SocketFactory
import com.jcraft.jsch.UserInfo
import java.io.InputStream
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap

/** Une session SSH dans le lien (AD-6). Chaque terminal, transfert et suivi est un canal de cette session. */
class Ssh(private val lien: Lien, private val secrets: Secrets, private val surFin: () -> Unit) {
    @Volatile private var session: Session? = null
    /** JSch ne réveille pas ces canaux à la fin de la session : ils attendraient deux heures. */
    private val enOuverture = ConcurrentHashMap.newKeySet<Channel>()

    val vivante get() = session?.isConnected == true && lien.vivant

    /** Attend la fin de l'échange SSH. Le lien n'a pas de limite de temps : c'est lui qui décide de la coupure. */
    fun connecter() {
        var mauvaiseCle = false
        val jsch = JSch()
        jsch.addIdentity(CleSsh(secrets.cle), null)
        jsch.hostKeyRepository = object : HostKeyRepository {
            override fun check(hote: String?, cle: ByteArray): Int {
                if (sha256(cle).contentEquals(secrets.ssh)) return HostKeyRepository.OK
                mauvaiseCle = true
                return HostKeyRepository.CHANGED
            }
            override fun add(cle: HostKey?, info: UserInfo?) {}
            override fun remove(hote: String?, type: String?) {}
            override fun remove(hote: String?, type: String?, cle: ByteArray?) {}
            override fun getKnownHostsRepositoryID() = "termconnect"
            override fun getHostKey() = emptyArray<HostKey>()
            override fun getHostKey(hote: String?, type: String?) = emptyArray<HostKey>()
        }
        val s = jsch.getSession(secrets.utilisateur, "termconnect", 22)
        s.setConfig("StrictHostKeyChecking", "yes")
        s.setConfig("server_host_key", CleSsh.TYPE)
        s.setConfig("PubkeyAcceptedAlgorithms", CleSsh.TYPE)
        s.setConfig("PreferredAuthentications", "publickey")
        s.setDaemonThread(true)
        s.setProxy(object : Proxy {
            override fun connect(fabrique: SocketFactory?, hote: String?, port: Int, limite: Int) {}
            override fun getInputStream() = lien.entree
            override fun getOutputStream() = lien.sortie
            override fun getSocket(): Socket? = null
            override fun close() {
                enOuverture.forEach { synchronized(it) { (it as Object).notifyAll() } }
                surFin()
            }
        })
        try {
            s.connect()
            session = s
        } catch (e: Exception) {
            throw Erreur(
                when {
                    mauvaiseCle -> CodeErreur.mauvais_laptop
                    e.message?.startsWith("Auth fail") == true -> CodeErreur.acces_retire
                    else -> CodeErreur.laptop_injoignable
                },
            )
        }
    }

    fun <C : Channel> ouvrir(type: String, preparer: (C) -> Unit = {}): C {
        val s = session ?: throw Erreur(CodeErreur.non_connecte)
        @Suppress("UNCHECKED_CAST") val canal = s.openChannel(type) as C
        preparer(canal)
        // Une coupure peut durer une heure : ne pas abandonner avant le lien.
        enOuverture += canal
        try {
            canal.connect(2 * 3600 * 1000)
        } finally {
            enOuverture -= canal
        }
        return canal
    }

    fun executer(commande: String): String {
        lateinit var sortie: InputStream
        val canal = ouvrir<ChannelExec>("exec") {
            it.setCommand(commande)
            sortie = it.inputStream
        }
        try {
            return String(sortie.readBytes())
        } finally {
            canal.disconnect()
        }
    }

    /** Lance une commande permanente et lit ses lignes jusqu'à la fin de la session. */
    fun lignes(commande: String, surOuverture: (ChannelExec) -> Unit = {}, surLigne: (String) -> Unit) {
        lateinit var sortie: InputStream
        val canal = ouvrir<ChannelExec>("exec") {
            it.setCommand(commande)
            sortie = it.inputStream
        }
        try {
            surOuverture(canal)
            sortie.bufferedReader().forEachLine(surLigne)
        } finally {
            canal.disconnect()
        }
    }

    /** Un canal vient de se fermer : est-ce toute la session ? JSch ferme les canaux un peu avant de le dire. */
    fun meurt(): Boolean {
        repeat(20) { if (!vivante) return true else Thread.sleep(50) }
        return false
    }

    fun sftp(): ChannelSftp = ouvrir("sftp")

    fun fermer() {
        session?.disconnect()
    }
}

/** Protège un texte pour le shell du laptop : `$3` serait sinon remplacé. */
fun citer(texte: String) = "'" + texte.replace("'", "'\\''") + "'"
