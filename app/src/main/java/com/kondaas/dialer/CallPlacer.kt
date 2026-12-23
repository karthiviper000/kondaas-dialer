package com.kondaas.dialer

import android.content.Context
import android.content.Intent
import android.net.Uri
import org.json.JSONObject
import java.time.Instant

/**
 * Places a company call over the phone network so the customer sees the Vonage number, never the staff SIM.
 *
 * Dial-through: the phone calls the office access number (from Airtel) and sends the optional PIN and the
 * customer's number as keypad tones. Vonage recognises the staff mobile and calls the customer from that
 * staff member's extension, and records the call. No internet is used.
 *
 * Pattern placeholders: {customer} and {pin}. Default: ",,{customer}#" (two pauses, number, #).
 */
class CallPlacer(private val context: Context, private val store: Store) {

    sealed class Result {
        data class Dialling(val via: String) : Result()
        data class WillRing(val via: String) : Result()
        data class Failed(val reason: String) : Result()
    }

    fun place(customerRaw: String): Result {
        val customer = Phone.clean(customerRaw)
        if (!Phone.valid(customer)) return Result.Failed("That doesn't look like a phone number")
        val cfg = store.config
        val access = cfg.optString("dialThroughNumber").takeIf { it.isNotBlank() && it != "null" }

        if (access != null) {
            val pin = store.pin
            val pattern = cfg.optString("dialThroughTemplate").takeIf { it.isNotBlank() && it != "null" }
                ?: if (pin.isNotEmpty()) ",,{pin}#,{customer}#" else ",,{customer}#"
            val tones = pattern.replace("{pin}", pin).replace("{customer}", customer.filter { it.isDigit() })
            val uri = Uri.parse("tel:" + Uri.encode(Phone.clean(access) + tones, ",;"))
            context.startActivity(Intent(Intent.ACTION_CALL, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            log(customer, "dial_through")
            return Result.Dialling("dial-through")
        }

        // Internet callback, only for signed-in phones and only if the switch allows it.
        if (!store.offlineMode && cfg.optBoolean("callbackAvailable", false)) {
            return try {
                Api(store).callback(customer)
                log(customer, "callback")
                Result.WillRing("callback")
            } catch (e: ApiException) {
                Result.Failed(e.message ?: "The switch could not place the call")
            } catch (e: Exception) {
                Result.Failed("Couldn't reach the switch at ${store.server} (${e.javaClass.simpleName}).")
            }
        }

        return Result.Failed("No dial-through number is set on this phone yet. Menu → Office numbers, or ask your admin.")
    }

    private fun log(customer: String, method: String) {
        store.addCall(
            JSONObject()
                .put("customer", customer)
                .put("direction", "outbound")
                .put("method", method)
                .put("startedAt", Instant.now().toString())
                .put("name", store.customerName(customer) ?: "")
        )
    }
}
