package io.github.mohamed22007.termconnect.moteur

import com.hivemq.client.mqtt.MqttClient
import com.hivemq.client.mqtt.MqttGlobalPublishFilter
import com.hivemq.client.mqtt.datatypes.MqttQos
import com.hivemq.client.mqtt.mqtt3.Mqtt3AsyncClient
import java.net.URI
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import org.json.JSONObject

/**
 * Échange chiffré par MQTT, sur tous les serveurs en même temps (PROTOCOLE.md, section 1).
 * Tout se passe sur `fil`, y compris les appels à `surPret` et `surMessage`.
 */
class Rendezvous(
    private val serveurs: List<ServeurRdv>,
    secret: ByteArray,
    private val fil: Executor,
    /** Un serveur de plus est prêt. */
    private val surPret: () -> Unit,
    private val surMessage: (JSONObject) -> Unit,
) {
    private val versLaptop = Sens(secret, Sens.VERS_LAPTOP)
    private val versTelephone = Sens(secret, Sens.VERS_TELEPHONE)
    private val vus = LinkedHashSet<String>()
    private var clients = emptyList<Mqtt3AsyncClient>()
    private val prets = HashSet<Mqtt3AsyncClient>()
    /** Change à chaque ouverture et fermeture : un client plus ancien doit s'arrêter. */
    @Volatile private var ouverture = 0

    val pret get() = prets.isNotEmpty()

    /** Ouvre, ou rouvre après un changement de réseau. */
    fun ouvrir() {
        fermer()
        clients = serveurs.mapNotNull { serveur -> runCatching { creer(serveur) }.getOrNull() }
    }

    fun envoyer(message: JSONObject) {
        val octets = versLaptop.chiffrer(message.toString())
        for (client in prets) {
            client.publishWith().topic(versLaptop.sujet).qos(MqttQos.AT_MOST_ONCE).retain(false).payload(octets).send()
        }
    }

    fun fermer() {
        ouverture++
        clients.forEach { it.disconnect() }
        clients = emptyList()
        prets.clear()
    }

    private fun creer(serveur: ServeurRdv): Mqtt3AsyncClient {
        val uri = URI(serveur.url)
        val mienne = ouverture
        lateinit var client: Mqtt3AsyncClient
        client = MqttClient.builder().useMqttVersion3()
            .identifier(b64(aleatoire(16)))
            .serverHost(uri.host).serverPort(if (uri.port > 0) uri.port else 443)
            .sslWithDefaultConfig()
            .webSocketConfig().serverPath(uri.path.trimStart('/')).applyWebSocketConfig()
            .automaticReconnect().initialDelay(1, TimeUnit.SECONDS).maxDelay(15, TimeUnit.SECONDS).applyAutomaticReconnect()
            .addDisconnectedListener {
                if (mienne != ouverture) it.reconnector.reconnect(false)
                fil.execute { prets.remove(client) }
            }
            // `disconnect` ne fait rien pendant l'attente d'un nouvel essai : le client revient alors ici.
            .addConnectedListener { fil.execute { if (mienne == ouverture) abonner(client) else client.disconnect() } }
            .buildAsync()
        client.publishes(MqttGlobalPublishFilter.ALL) { publication ->
            val octets = publication.payloadAsBytes
            fil.execute { if (client in clients) recevoir(octets) }
        }
        val connexion = client.connectWith().cleanSession(true).keepAlive(30)
        if (serveur.utilisateur != null) {
            connexion.simpleAuth().username(serveur.utilisateur)
                .password((serveur.motdepasse ?: "").toByteArray()).applySimpleAuth()
        }
        connexion.send()
        return client
    }

    private fun abonner(client: Mqtt3AsyncClient) {
        client.subscribeWith().topicFilter(versTelephone.sujet).qos(MqttQos.AT_MOST_ONCE).send().whenComplete { _, erreur ->
            if (erreur == null) fil.execute { if (client in clients && prets.add(client)) surPret() }
        }
    }

    private fun recevoir(octets: ByteArray) {
        val message = versTelephone.dechiffrer(octets) ?: return
        if (!vus.add(message.optString("id"))) return
        if (vus.size > 500) vus.remove(vus.first())
        surMessage(message)
    }
}
