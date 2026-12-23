package com.kondaas.dialer

import android.content.Context
import org.json.JSONObject
import java.time.Instant

/**
 * Asks the office switch for a call. The switch rings this phone, then the customer, who sees the
 * company (Vonage) number. The phone never dials anything itself.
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
            Api(store).callback(customer)
            store.markCallbackRequested(customer)
            log(customer, "callback")
            Result.WillRing(store.user.optString("vonage_number").ifEmpty { "the company number" })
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
