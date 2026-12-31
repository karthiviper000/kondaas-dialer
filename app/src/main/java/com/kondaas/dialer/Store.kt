package com.kondaas.dialer

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** Everything the app keeps on the phone, so calling works with no internet. */
class Store(context: Context) {
    val context: Context = context.applicationContext ?: context
    private val p = context.getSharedPreferences("dialer", Context.MODE_PRIVATE)

    /** The company switch, built into the app. Addresses saved by older versions are ignored. */
    val server: String get() = BuildConfig.SWITCH_URL

    /** midnight | kondaas | red | dark | winter */
    var theme: String
        get() = p.getString("theme", "midnight") ?: "midnight"
        set(v) = p.edit().putString("theme", v).apply()

    /** 1 = ACTION_CALL (v2.2), 2 = TelecomManager.placeCall */
    var callMethod: Int
        get() = p.getInt("callMethod", 1)
        set(v) = p.edit().putInt("callMethod", v).apply()

    var token: String?
        get() = p.getString("token", null)
        set(v) = p.edit().putString("token", v).apply()

    var user: JSONObject
        get() = JSONObject(p.getString("user", "{}") ?: "{}")
        set(v) = p.edit().putString("user", v.toString()).apply()

    /** dialThroughNumber, dialThroughTemplate, callbackAvailable */
    var config: JSONObject
        get() = JSONObject(p.getString("config", "{}") ?: "{}")
        set(v) = p.edit().putString("config", v.toString()).apply()

    /** [{phone, name}] */
    var customers: JSONArray
        get() = JSONArray(p.getString("customers", "[]") ?: "[]")
        set(v) = p.edit().putString("customers", v.toString()).apply()

    /** Calls placed or received on this phone, waiting to be sent to the switch. */
    var pendingLog: JSONArray
        get() = JSONArray(p.getString("pendingLog", "[]") ?: "[]")
        set(v) = p.edit().putString("pendingLog", v.toString()).apply()

    /** Last 50 calls shown on the main screen. */
    var recent: JSONArray
        get() = JSONArray(p.getString("recent", "[]") ?: "[]")
        set(v) = p.edit().putString("recent", v.toString()).apply()

    /** Colleagues, for names on calls and the chat list. */
    var people: JSONArray
        get() = JSONArray(p.getString("people", "[]") ?: "[]")
        set(v) = p.edit().putString("people", v.toString()).apply()

    /** Newest chat message this phone has shown or notified about. */
    var chatSeen: Int
        get() = p.getInt("chatSeen", 0)
        set(v) = p.edit().putInt("chatSeen", v).apply()

    /** Size of text and buttons: 0.88 small, 1 normal, 1.15 large, 1.3 extra large. */
    var size: Float
        get() = p.getFloat("size", 1f)
        set(v) = p.edit().putFloat("size", v).apply()

    /** Newest group invitation this phone has notified about. */
    var inviteSeen: Int
        get() = p.getInt("inviteSeen", 0)
        set(v) = p.edit().putInt("inviteSeen", v).apply()

    /** Keep a connection open for messages, so they arrive at once with the app closed. */
    var instant: Boolean
        get() = p.getBoolean("instant", true)
        set(v) = p.edit().putBoolean("instant", v).apply()
    var askedCard: Boolean
        get() = p.getBoolean("askedCard", false)
        set(v) = p.edit().putBoolean("askedCard", v).apply()
    var askedBattery: Boolean
        get() = p.getBoolean("askedBattery", false)
        set(v) = p.edit().putBoolean("askedBattery", v).apply()

    /** False while the person waits for a company number: chat works, the dial pad doesn't yet. */
    val hasNumber: Boolean get() = !user.isNull("vonage_number") && user.optString("vonage_number").isNotBlank()

    /** Name of the colleague this company number belongs to. */
    fun colleagueName(number: String): String? {
        val key = Phone.last10(number)
        if (key.length < 10) return null
        val list = people
        for (i in 0 until list.length()) { val o = list.getJSONObject(i); if (!o.isNull("number") && Phone.last10(o.optString("number")) == key) return o.optString("name") }
        return null
    }

    val signedIn get() = token != null

    fun saveSession(json: JSONObject) {
        token = json.getString("token")
        user = json.getJSONObject("user")
        json.optJSONObject("config")?.let { config = it }
        json.optJSONArray("customers")?.let { customers = it }
    }

    fun signOut() {
        p.edit().remove("token").remove("user").remove("customers").remove("people").remove("chatSeen").remove("inviteSeen").remove("recent").remove("pendingLog").apply()
    }

    /** The customer of the last call request, if made in the last 2 minutes. */
    fun pendingCallback(): String? {
        val at = p.getLong("cb_at", 0L)
        if (System.currentTimeMillis() - at > 120_000) return null
        return p.getString("cb_customer", null)
    }

    fun markCallbackRequested(customer: String) =
        p.edit().putString("cb_customer", customer).putLong("cb_at", System.currentTimeMillis()).apply()

    fun clearCallback() = p.edit().remove("cb_customer").remove("cb_at").apply()

    fun customerName(number: String): String? {
        val key = Phone.last10(number)
        if (key.length < 7) return null
        val list = customers
        for (i in 0 until list.length()) {
            val c = list.getJSONObject(i)
            if (Phone.last10(c.optString("phone")) == key) return c.optString("name").ifEmpty { null }
        }
        return null
    }

    fun addCall(entry: JSONObject) {
        val pend = pendingLog
        pend.put(entry)
        pendingLog = pend
        addRecent(entry)
    }

    /** Only in this phone's list; the switch has the call already. */
    fun addRecent(entry: JSONObject) {
        val r = JSONArray().put(entry)
        val old = recent
        for (i in 0 until minOf(old.length(), 49)) r.put(old.get(i))
        recent = r
    }
}

object Phone {
    fun last10(n: String): String = n.filter { it.isDigit() }.takeLast(10)

    /** "98765 43210" -> "9876543210"; keeps a leading + and country code if given. */
    fun clean(n: String): String {
        val t = n.trim()
        val digits = t.filter { it.isDigit() }
        return if (t.startsWith("+")) "+$digits" else digits
    }

    fun valid(n: String): Boolean = clean(n).filter { it.isDigit() }.length in 10..13
}
