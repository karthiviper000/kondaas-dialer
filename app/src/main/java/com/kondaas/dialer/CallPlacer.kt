package com.kondaas.dialer

import android.content.Context
import android.content.Intent
import android.net.Uri
import org.json.JSONObject
import java.time.Instant

/**
 * Places a company call so the customer sees the company (Vonage) number, never the staff SIM.
 * Main way: a small request over mobile data; the office switch rings this phone, then the customer.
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

        // Main way: ask the office switch over mobile data. It rings this phone, then the customer,
        // who sees the company number. Only a few bytes of data are used; the call itself is a normal call.
        if (!store.offlineMode && store.token != null && cfg.optBoolean("callbackAvailable", false)) {
            try {
                Api(store).callback(customer)
                store.markCallbackRequested(customer)
                log(customer, "callback")
                return Result.WillRing(store.user.optString("vonage_number").ifEmpty { "the company number" })
            } catch (e: ApiException) {
                if (access == null) return Result.Failed(e.message ?: "The office switch could not place the call")
            } catch (e: Exception) {
                if (access == null) return Result.Failed("Couldn't reach the office switch. Check mobile data is on.\n(${store.server}, ${e.javaClass.simpleName})")
            }
        }

        // Backup: dial-through over the phone line, if the office has one.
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

        return Result.Failed("Sign in to the office switch first (Settings → Sign out, then sign in).")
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
