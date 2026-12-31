package io.github.mohamed22007.termconnect.moteur

import android.content.Context
import java.nio.ByteBuffer
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import org.webrtc.CandidatePairChangeEvent
import org.webrtc.DataChannel
import org.webrtc.IceCandidate
import org.webrtc.Logging
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtcCertificatePem
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription

/**
 * Une connexion WebRTC avec un seul canal. Les appels à `suite` arrivent sur `fil`, jamais sur un fil de WebRTC :
 * WebRTC attend ses propres fils pendant un envoi, un verrou pris des deux côtés bloquerait tout.
 */
class TunnelWebRtc(
    contexte: Context,
    private val fil: ScheduledExecutorService,
    nomCanal: String,
    certificat: RtcCertificatePem?,
    private val suite: Suite,
) : Tunnel {
    interface Suite {
        fun offre(sdp: String)
        fun candidat(candidat: String, mid: String)
        fun ouvert()
        fun message(octets: ByteArray)
        /** Le tunnel ne répond plus, mais peut encore revenir. */
        fun faible()
        fun mort()
    }

    private var ferme = false
    private val connexion: PeerConnection
    private val canal: DataChannel

    init {
        val config = PeerConnection.RTCConfiguration(
            STUN.map { PeerConnection.IceServer.builder(it).createIceServer() },
        ).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            tcpCandidatePolicy = PeerConnection.TcpCandidatePolicy.DISABLED
            certificate = certificat
        }
        connexion = fabrique(contexte).createPeerConnection(config, Observateur())!!
        canal = connexion.createDataChannel(nomCanal, DataChannel.Init())
        canal.registerObserver(object : DataChannel.Observer {
            override fun onBufferedAmountChange(avant: Long) {}
            override fun onStateChange() = surFil {
                when (canal.state()) {
                    DataChannel.State.OPEN -> suite.ouvert()
                    DataChannel.State.CLOSED -> mourir()
                    else -> {}
                }
            }
            override fun onMessage(tampon: DataChannel.Buffer) {
                val octets = ByteArray(tampon.data.remaining()).also { tampon.data.get(it) }
                surFil { suite.message(octets) }
            }
        })
        connexion.createOffer(object : ObservateurSdp() {
            override fun onCreateSuccess(description: SessionDescription) = surFil {
                connexion.setLocalDescription(ObservateurSdp(), description)
                suite.offre(description.description)
            }
        }, MediaConstraints())
    }

    fun repondre(sdp: String) = connexion.setRemoteDescription(ObservateurSdp(), SessionDescription(SessionDescription.Type.ANSWER, sdp))

    fun ajouterCandidat(candidat: String, mid: String) = connexion.addIceCandidate(IceCandidate(mid, 0, candidat))

    override fun envoyer(octets: ByteArray) = envoyer(octets, true)
    fun envoyerTexte(texte: String) = envoyer(texte.toByteArray(), false)

    private fun envoyer(octets: ByteArray, binaire: Boolean): Boolean = synchronized(this) {
        !ferme && canal.send(DataChannel.Buffer(ByteBuffer.wrap(octets), binaire))
    }

    /** La fermeture attend les fils de WebRTC : elle se fait plus tard, hors de tout verrou. */
    override fun fermer() {
        synchronized(this) {
            if (ferme) return
            ferme = true
        }
        fil.execute {
            canal.unregisterObserver()
            canal.close()
        }
        // Laisse partir ce qui est déjà en file, par exemple FIN.
        fil.schedule({ canal.dispose(); connexion.dispose() }, 1, TimeUnit.SECONDS)
    }

    private fun mourir() {
        fermer()
        suite.mort()
    }

    /** Rien n'est livré après `fermer`, même ce qui attendait déjà sur `fil`. */
    private fun surFil(action: () -> Unit) = fil.execute { if (!synchronized(this) { ferme }) action() }

    private open class ObservateurSdp : SdpObserver {
        override fun onCreateSuccess(description: SessionDescription) {}
        override fun onSetSuccess() {}
        override fun onCreateFailure(erreur: String) {}
        override fun onSetFailure(erreur: String) {}
    }

    private inner class Observateur : PeerConnection.Observer {
        override fun onIceCandidate(c: IceCandidate) = surFil { suite.candidat(c.sdp, c.sdpMid) }
        override fun onConnectionChange(etat: PeerConnection.PeerConnectionState) = surFil {
            when (etat) {
                PeerConnection.PeerConnectionState.DISCONNECTED -> suite.faible()
                PeerConnection.PeerConnectionState.FAILED -> mourir()
                else -> {}
            }
        }
        override fun onSignalingChange(e: PeerConnection.SignalingState) {}
        override fun onIceConnectionChange(e: PeerConnection.IceConnectionState) {}
        override fun onIceConnectionReceivingChange(recoit: Boolean) {}
        override fun onIceGatheringChange(e: PeerConnection.IceGatheringState) {}
        override fun onIceCandidatesRemoved(c: Array<IceCandidate>) {}
        override fun onSelectedCandidatePairChanged(e: CandidatePairChangeEvent) {}
        override fun onAddStream(m: MediaStream) {}
        override fun onRemoveStream(m: MediaStream) {}
        override fun onDataChannel(c: DataChannel) {}
        override fun onRenegotiationNeeded() {}
    }

    companion object {
        private val STUN = listOf("stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302")
        private var fabrique: PeerConnectionFactory? = null

        @Synchronized private fun fabrique(contexte: Context): PeerConnectionFactory = fabrique ?: run {
            PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(contexte).createInitializationOptions())
            PeerConnectionFactory.builder().createPeerConnectionFactory().also {
                fabrique = it
                // Sinon, WebRTC écrit des adresses IP dans logcat.
                Logging.enableLogToDebugOutput(Logging.Severity.LS_NONE)
            }
        }

        /** À garder pour tous les essais d'un même appairage : le laptop reconnaît ce certificat. */
        fun nouveauCertificat(contexte: Context): RtcCertificatePem {
            fabrique(contexte)
            return RtcCertificatePem.generateCertificate(PeerConnection.KeyType.ECDSA)
        }
    }
}
