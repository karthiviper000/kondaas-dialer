package com.kondaas.dialer

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Telephony
import android.telephony.SmsManager
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Office gateway phone only (turned on in the app's menu). When a staff phone texts "CALL <number>"
 * to this phone's SIM, pass it to the switch over the office network. The switch checks the sender
 * is a registered staff mobile, then has Vonage ring the staff phone and the customer.
 * If the switch can't place the call, the staff phone gets a text back saying why.
 */
class SmsGatewayReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val store = Store(context)
        if (!store.gatewayEnabled || store.server.isEmpty() || store.gatewaySecret.isEmpty()) return

        val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
        val from = messages.firstOrNull()?.originatingAddress ?: return
        val text = messages.joinToString("") { it.messageBody ?: "" }.trim()
        // Only staff commands are passed on; other texts to the office SIM (bank, operator) stay on this phone.
        val first = text.uppercase().split(Regex("\\s+")).firstOrNull() ?: return
        if (first !in setOf("CALL", "C", "AVAILABLE", "BUSY", "LEAVE", "OFFLINE")) return

        val pending = goAsync()
        thread {
            try {
                val reply = forward(store, from, text)
                if (reply != null) send(context, from, reply)
                store.gatewayCount = store.gatewayCount + 1
            } catch (e: Exception) {
                send(context, from, "Kondaas Dialer: the office switch is not reachable right now. Try again shortly.")
            } finally {
                pending.finish()
            }
        }
    }

    /** Returns a text to send back to the staff phone, or null if none is needed. */
    private fun forward(store: Store, from: String, text: String): String? {
        val conn = URL(store.server + "/api/sms").openConnection() as HttpURLConnection
        conn.requestMethod = "POST"
        conn.connectTimeout = 6000
        conn.readTimeout = 20000
        conn.doOutput = true
        conn.setRequestProperty("Content-Type", "application/json")
        conn.setRequestProperty("X-Gateway-Secret", store.gatewaySecret)
        conn.outputStream.use { it.write(JSONObject().put("from", from).put("text", text).toString().toByteArray()) }
        val status = conn.responseCode
        val body = (if (status in 200..299) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
        conn.disconnect()
        if (status == 403) return "Kondaas Dialer: the office gateway is not set up correctly (secret). Tell your admin."
        val json = try { JSONObject(body) } catch (e: Exception) { JSONObject() }
        if (json.optBoolean("ignore")) return null
        return json.optString("reply").ifEmpty { null }
    }

    @Suppress("DEPRECATION")
    private fun send(context: Context, to: String, text: String) {
        try {
            val sm = if (Build.VERSION.SDK_INT >= 31) context.getSystemService(SmsManager::class.java) else SmsManager.getDefault()
            sm.sendTextMessage(to, null, text.take(160), null, null)
        } catch (_: Exception) {
            // No SMS permission or no signal; nothing more to do.
        }
    }
}
