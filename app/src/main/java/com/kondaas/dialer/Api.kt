package com.kondaas.dialer

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class ApiException(val status: Int, message: String) : Exception(message)

/** Network helpers and the connection check shown in Settings. */
object Net {
    fun wifiNetwork(context: Context): android.net.Network? {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        @Suppress("DEPRECATION")
        return cm.allNetworks.firstOrNull { n ->
            cm.getNetworkCapabilities(n)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
        }
    }

    private fun describe(context: Context, n: android.net.Network?): String {
        if (n == null) return "none"
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val caps = cm.getNetworkCapabilities(n)
        val kind = when {
            caps == null -> "unknown"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "mobile data"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "VPN"
            else -> "other"
        }
        val ips = cm.getLinkProperties(n)?.linkAddresses?.joinToString { it.address.hostAddress ?: "" } ?: ""
        return "$kind ($ips)"
    }

    private fun tryGet(n: android.net.Network?, url: String): String = try {
        val u = URL(url)
        val c = (if (n != null) n.openConnection(u) else u.openConnection()) as HttpURLConnection
        c.connectTimeout = 5000
        c.readTimeout = 5000
        val code = c.responseCode
        c.disconnect()
        "OK (HTTP $code)"
    } catch (e: Exception) {
        "FAILED: ${e.javaClass.simpleName}: ${e.message}"
    }

    /** Runs on a background thread. */
    fun check(context: Context, server: String): String {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val wifi = wifiNetwork(context)
        val target = server.trimEnd('/') + "/api/me"
        return buildString {
            appendLine("Switch address: $server")
            appendLine("Default network: ${describe(context, cm.activeNetwork)}")
            appendLine("Wi-Fi network: ${describe(context, wifi)}")
            appendLine()
            appendLine("Through Wi-Fi: " + if (wifi != null) tryGet(wifi, target) else "no Wi-Fi connected")
            appendLine("Through default: " + tryGet(null, target))
            appendLine()
            appendLine("OK (HTTP 401) also means the switch was reached.")
        }
    }
}

/** Talks to the office switch. Call from a background thread. */
class Api(private val store: Store) {

    fun request(method: String, path: String, body: JSONObject? = null, timeoutMs: Int = 8000): JSONObject {
        // Prefer the Wi-Fi network: some phones (OPPO "dual channel" etc.) send app traffic over mobile
        // data even while on Wi-Fi, and mobile data cannot reach a PC on the office network.
        val url = URL(store.server + path)
        val wifi = Net.wifiNetwork(store.context)
        val conn = (if (wifi != null) wifi.openConnection(url) else url.openConnection()) as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = timeoutMs
        conn.readTimeout = timeoutMs
        conn.setRequestProperty("Accept", "application/json")
        store.token?.let { conn.setRequestProperty("Authorization", "Bearer $it") }
        if (body != null) {
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            conn.outputStream.use { it.write(body.toString().toByteArray()) }
        }
        val status = conn.responseCode
        val text = (if (status in 200..299) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
        conn.disconnect()
        val json = try { JSONObject(text) } catch (e: Exception) { JSONObject() }
        if (status !in 200..299) throw ApiException(status, json.optString("error", "Server error $status"))
        return json
    }

    fun login(username: String, password: String): JSONObject =
        request("POST", "/api/login", JSONObject().put("username", username).put("password", password).put("kind", "app"))

    fun bootstrap(): JSONObject = request("GET", "/api/app/bootstrap")

    fun setStatus(status: String): JSONObject = request("POST", "/api/app/status", JSONObject().put("status", status))

    fun callback(customer: String): JSONObject = request("POST", "/api/app/call", JSONObject().put("customer", customer), 15000)

    /** Sends calls made on the phone to the switch; clears them on success. */
    fun flushLog() {
        val pending = store.pendingLog
        if (pending.length() == 0) return
        request("POST", "/api/app/calllog", JSONObject().put("entries", pending))
        store.pendingLog = org.json.JSONArray()
    }

    companion object {
        fun online(context: Context): Boolean {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return false
            return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
        }
    }
}
