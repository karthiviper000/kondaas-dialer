package com.kondaas.dialer

import android.content.Context
import android.content.Intent
import android.net.Uri
import org.json.JSONObject
import java.time.Instant

/**
 * Places a company call so the customer sees the Vonage number, never the staff SIM.
 *
 * In order of preference:
 *  1. Dial-through: the phone calls the office access number over the normal phone network and sends
 *     the customer's number as tones. Needs no internet. Requires DIAL_THROUGH_NUMBER on the switch.
 *  2. Callback over the internet, only if the switch allows it (ALLOW_INTERNET_CALLBACK, off by default).
 */
class CallPlacer(private val context: Context, private val store: Store) {

    sealed class Result {
        data class Dialling(val via: String) : Result()
        data class WillRing(val via: String) : Result()
        data class Failed(val reason: String) : Result()
    }

    /** Runs on a background thread (callback needs the network). */
    fun place(customerRaw: String): Result {
        val customer = Phone.clean(customerRaw)
        if (!Phone.valid(customer)) return Result.Failed("That doesn't look like a phone number")
        val cfg = store.config
        val access = cfg.optString("dialThroughNumber").takeIf { it.isNotBlank() && it != "null" }

        if (access != null) {
            val template = cfg.optString("dialThroughTemplate", ",,{customer}#")
            val tail = template.replace("{customer}", customer.filter { it.isDigit() })
            val uri = Uri.parse("tel:" + Uri.encode(Phone.clean(access) + tail, ",;"))
            context.startActivity(Intent(Intent.ACTION_CALL, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            log(customer, "dial_through")
            return Result.Dialling("dial-through")
        }

        // Internet callback only if the switch allows it (ALLOW_INTERNET_CALLBACK=true).
        if (cfg.optBoolean("callbackAvailable", false)) {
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

        return Result.Failed(
            "The office dial-through number isn't set up yet. Ask your admin (menu → Office number)."
        )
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
