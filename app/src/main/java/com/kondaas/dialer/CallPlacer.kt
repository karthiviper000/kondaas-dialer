package com.kondaas.dialer

import android.content.Context
import android.content.Intent
import android.net.Uri
import org.json.JSONObject
import java.time.Instant

/**
 * Tap-to-call: tells the office switch which customer (a few bytes of data), then calls the staff
 * member's company number as a normal phone call. The switch moves that call to the customer, who
 * sees the company number. The call itself never uses the internet.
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
        if (store.token == null) return Result.Failed("Not signed in to the office switch. Settings → Sign out, then sign in.")
        return try {
            val r = Api(store).callback(customer)
            log(customer, "tap")
            if (r.optString("mode") == "dialin") {
                // The switch is waiting: call the company number now; the switch moves this call to the customer.
                val dial = r.optString("dial")
                context.startActivity(
                    Intent(Intent.ACTION_CALL, Uri.parse("tel:" + Uri.encode(dial)))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                )
                Result.Dialling(dial)
            } else {
                store.markCallbackRequested(customer)
                Result.WillRing(store.user.optString("vonage_number").ifEmpty { "the company number" })
            }
        } catch (e: ApiException) {
            Result.Failed(e.message ?: "The office switch could not place the call")
        } catch (e: Exception) {
            Result.Failed("Couldn't reach the office switch at ${store.server}. Check Wi-Fi or mobile data. (${e.javaClass.simpleName})")
        }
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
