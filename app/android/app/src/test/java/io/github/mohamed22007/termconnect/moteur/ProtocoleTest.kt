package io.github.mohamed22007.termconnect.moteur

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Test

/** Les mêmes exemples servent aux tests du laptop. */
class ProtocoleTest {
    private fun egaux(a: JSONObject, b: JSONObject?) = assertEquals(a.champs(), b?.champs())
    private fun JSONObject.champs() = keys().asSequence().associateWith { get(it) }

    private fun exemple(nom: String) = JSONObject(File(System.getProperty("exemples"), "$nom.json").readText())

    @Test fun `cles, sujets et messages du rendez-vous`() {
        val e = exemple("rendezvous")
        val sens = e.getJSONObject("sens")
        val messages = e.getJSONArray("messages")
        assertEquals(2, messages.length())
        for (i in 0 until messages.length()) {
            val m = messages.getJSONObject(i)
            val s = Sens(deB64(e.getString("secret")), m.getString("sens"))
            assertEquals(sens.getJSONObject(m.getString("sens")).getString("sujet"), s.sujet)
            assertEquals(sens.getJSONObject(m.getString("sens")).getString("cle"), b64(s.cle))
            assertEquals(m.getString("chiffre"), b64(s.chiffrer(m.getString("clair"), deB64(m.getString("nonce")))))
            egaux(JSONObject(m.getString("clair")), s.dechiffrer(deB64(m.getString("chiffre"))))
        }
    }

    @Test fun `message illisible ignore`() {
        val laptop = Sens(ByteArray(32), Sens.VERS_LAPTOP)
        val bon = laptop.chiffrer("{}")
        assertNull(Sens(ByteArray(32), Sens.VERS_TELEPHONE).dechiffrer(bon))
        assertNull(laptop.dechiffrer(bon.clone().also { it[bon.size - 1] = (it[bon.size - 1] + 1).toByte() }))
        assertNull(laptop.dechiffrer(bon.clone().also { it[0] = 2 }))
        assertNull(laptop.dechiffrer(ByteArray(0)))
        assertNull(laptop.dechiffrer(laptop.chiffrer("pas du JSON")))
        assertNull(laptop.dechiffrer(laptop.chiffrer("{\"a\":\"${"x".repeat(17_000)}\"}")))
    }

    @Test fun `QR code`() {
        val e = exemple("qr")
        val qr = QrCode.lire(e.getString("valide"))
        assertEquals("ZGVmZ2hpamtsbW5vcHFycw", qr.laptop)
        assertArrayEquals(ByteArray(32) { it.toByte() }, qr.secret)
        assertArrayEquals(ByteArray(32) { (it + 9).toByte() }, qr.cert)
        assertArrayEquals(ByteArray(32) { (it + 90).toByte() }, qr.ssh)
        assertEquals(1798700000, qr.fin)
        assertEquals(listOf("u", null), qr.rdv.map { it.utilisateur })
        assertEquals("wss://broker.emqx.io:8084/mqtt", qr.rdv[1].url)
        val autres = e.getJSONObject("autres")
        for (texte in autres.keys().asSequence() + "TC1:{}") {
            try {
                QrCode.lire(texte)
                fail(texte)
            } catch (x: Erreur) {
                assertEquals(autres.optString(texte, "pas_term_connect"), x.code.name)
            }
        }
    }

    @Test fun `certificat du laptop`() {
        val attendu = ByteArray(32) { it.toByte() }
        fun ligne(octets: ByteArray, type: String = "sha-256") = "a=fingerprint:$type " + octets.joinToString(":") { "%02X".format(it) }
        val bonne = ligne(attendu)
        val fausse = ligne(ByteArray(32) { 7 })
        fun accepte(vararg lignes: String) = Essai.certificatAttendu((listOf("v=0") + lignes + "a=setup:active").joinToString("\r\n"), attendu)
        assertTrue(accepte(bonne))
        assertTrue(accepte(bonne.lowercase(), "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", bonne))
        assertFalse(accepte())
        assertFalse(accepte(fausse))
        assertFalse(accepte(bonne, "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", fausse))
        assertFalse(accepte(fausse, bonne))
        assertFalse(accepte(ligne(attendu, "sha-1")))
    }

    @Test fun trames() {
        val trames = exemple("trames").getJSONArray("trames")
        assertEquals(7, trames.length())
        for (i in 0 until trames.length()) {
            val t = trames.getJSONObject(i)
            val octets = deB64(t.getString("octets"))
            val type = t.getInt("type")
            assertEquals(type, octets[0].toInt())
            when (type) {
                Trame.DONNEES -> {
                    assertArrayEquals(octets, Trame.donnees(t.getLong("position"), deB64(t.getString("donnees"))))
                    assertEquals(t.getLong("position"), Trame.lirePosition(octets))
                }
                Trame.RECU -> {
                    assertArrayEquals(octets, Trame.recu(t.getLong("recu")))
                    assertEquals(t.getLong("recu"), Trame.lirePosition(octets))
                }
                Trame.PING, Trame.PONG -> assertArrayEquals(octets, Trame.simple(type))
                else -> {
                    egaux(t.getJSONObject("json"), Trame.lireJson(octets))
                    egaux(t.getJSONObject("json"), Trame.lireJson(Trame.json(type, t.getJSONObject("json"))))
                }
            }
        }
    }
}
