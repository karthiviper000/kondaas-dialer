package com.kondaas.dialer

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.telephony.SmsManager
import org.json.JSONObject
import java.time.Instant

/**
 * Places a company call so the customer sees the Vonage number, never the staff SIM.
 *
 * In order of preference:
 *  1. Dial-through: the phone calls the office access number over the normal phone network and sends
 *     the customer's number as tones. Needs no internet. Requires DIAL_THROUGH_NUMBER on the switch.
 *  2. Callback: the switch asks Vonage to ring this phone, then the customer. Needs internet briefly.
 *  3. SMS: the phone texts the switch "CALL <number>"; the switch then does a callback. Needs no internet.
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

        // Always try the switch directly: office Wi-Fi often reaches it even when Android says "no internet".
        if (cfg.optBoolean("callbackAvailable", true)) {
            try {
                Api(store).callback(customer)
                log(customer, "callback")
                return Result.WillRing("callback")
            } catch (e: ApiException) {
                // The switch answered but refused (e.g. Vonage error): show why.
                return trySms(customer) ?: Result.Failed(e.message ?: "The switch could not place the call")
            } catch (e: Exception) {
                // Switch not reachable from this network: fall through to offline methods.
                return trySms(customer) ?: Result.Failed(
                    "Couldn't reach the switch at ${store.server} (${e.javaClass.simpleName}). " +
                        "Check the phone is on the office Wi-Fi and the switch is running. " +
                        "Calling with no internet needs a dial-through or SMS number on the switch."
                )
            }
        }

        return trySms(customer) ?: Result.Failed(
            "No dial-through or SMS number is set up on the switch. Ask your admin."
        )
    }

    private fun trySms(customer: String): Result? {
        val sms = store.config.optString("smsTriggerNumber").takeIf { it.isNotBlank() && it != "null" } ?: return null
        smsManager().sendTextMessage(Phone.clean(sms), null, "CALL $customer", null, null)
        log(customer, "sms")
        return Result.WillRing("SMS")
    }

    @Suppress("DEPRECATION")
    private fun smsManager(): SmsManager =
        if (Build.VERSION.SDK_INT >= 31) context.getSystemService(SmsManager::class.java) else SmsManager.getDefault()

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
