package com.kondaas.dialer

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** Everything the app keeps on the phone, so calling works with no internet. */
class Store(context: Context) {
    private val p = context.getSharedPreferences("dialer", Context.MODE_PRIVATE)

    var server: String
        get() = p.getString("server", "") ?: ""
        set(v) = p.edit().putString("server", v.trimEnd('/')).apply()

    var token: String?
        get() = p.getString("token", null)
        set(v) = p.edit().putString("token", v).apply()

    var user: JSONObject
        get() = JSONObject(p.getString("user", "{}") ?: "{}")
        set(v) = p.edit().putString("user", v.toString()).apply()

    /** dialThroughNumber, dialThroughTemplate, smsTriggerNumber, callbackAvailable */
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

    /** Office gateway phone: forwards staff SMS requests to the switch. */
    var gatewayEnabled: Boolean
        get() = p.getBoolean("gatewayEnabled", false)
        set(v) = p.edit().putBoolean("gatewayEnabled", v).apply()

    var gatewaySecret: String
        get() = p.getString("gatewaySecret", "") ?: ""
        set(v) = p.edit().putString("gatewaySecret", v.trim()).apply()

    var gatewayCount: Int
        get() = p.getInt("gatewayCount", 0)
        set(v) = p.edit().putInt("gatewayCount", v).apply()

    /** Staff phone set up without sign-in: phone network only (SMS / dial-through), never internet. */
    var offlineMode: Boolean
        get() = p.getBoolean("offlineMode", false)
        set(v) = p.edit().putBoolean("offlineMode", v).apply()

    val signedIn get() = (token != null && server.isNotEmpty()) || offlineMode

    /** Set the office numbers by hand (offline setup). */
    fun saveOfficeNumbers(name: String, smsNumber: String, dialThrough: String) {
        user = JSONObject().put("name", name.ifBlank { "Staff" }).put("status", user.optString("status", "available"))
        config = JSONObject()
            .put("smsTriggerNumber", smsNumber.trim().ifEmpty { JSONObject.NULL })
            .put("dialThroughNumber", dialThrough.trim().ifEmpty { JSONObject.NULL })
            .put("dialThroughTemplate", config.optString("dialThroughTemplate", ",,{customer}#"))
            .put("callbackAvailable", false)
        offlineMode = true
    }

    fun saveSession(json: JSONObject) {
        token = json.getString("token")
        user = json.getJSONObject("user")
        json.optJSONObject("config")?.let { config = it }
        json.optJSONArray("customers")?.let { customers = it }
    }

    fun signOut() {
        p.edit().remove("token").remove("user").remove("customers").remove("offlineMode").apply()
    }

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
