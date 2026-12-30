package com.kondaas.dialer

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class ApiException(val status: Int, message: String) : Exception(message)

/** Network helpers and the connection check shown in Settings. */
object Net {
    /** "Wi-Fi" or "Mobile data", for the dashboard. */
    fun kind(context: Context): String {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val caps = cm.getNetworkCapabilities(cm.activeNetwork)
        return if (caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true) "Wi-Fi" else "Mobile data"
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

    private fun tryGet(url: String): String = try {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = 10000
        c.readTimeout = 10000
        val code = c.responseCode
        c.disconnect()
        "OK (HTTP $code)"
    } catch (e: Exception) {
        "FAILED: ${e.javaClass.simpleName}: ${e.message}"
    }

    /** Runs on a background thread. */
    fun check(context: Context, server: String): String {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val target = server.trimEnd('/') + "/api/me"
        return buildString {
            appendLine("Connected through: ${describe(context, cm.activeNetwork)}")
            appendLine("Company switch: " + tryGet(target))
            appendLine()
            appendLine("OK (HTTP 401) also means the switch was reached.")
        }
    }
}

/**
 * Talks to the company switch at the address built into the app (BuildConfig.SWITCH_URL), over whatever
 * internet the phone has. Call from a background thread.
 */
class Api(private val store: Store) {

    fun request(method: String, path: String, body: JSONObject? = null, timeoutMs: Int = 12000, background: Boolean = false): JSONObject {
        val conn = URL(store.server + path).openConnection() as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = timeoutMs
        conn.readTimeout = timeoutMs
        conn.setRequestProperty("Accept", "application/json")
        store.token?.let { conn.setRequestProperty("Authorization", "Bearer $it") }
        // Lets the dashboard show which phones are connected, how, and on which app version.
        conn.setRequestProperty("X-App-Version", BuildConfig.VERSION_NAME)
        conn.setRequestProperty("X-Device", "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}")
        conn.setRequestProperty("X-Android", android.os.Build.VERSION.RELEASE)
        if (background) conn.setRequestProperty("X-Background", "1")
        conn.setRequestProperty("X-Network", Net.kind(store.context))
        if (body != null) {
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            conn.outputStream.use { it.write(body.toString().toByteArray()) }
        }
        val status = conn.responseCode
        val text = (if (status in 200..299) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
        conn.disconnect()
        val json = try { JSONObject(text) } catch (e: Exception) {
            // Not our switch talking: the tunnel is up but the switch behind it is not.
            throw java.io.IOException("no answer from the switch (HTTP $status)")
        }
        if (status !in 200..299) throw ApiException(status, json.optString("error", "Server error $status"))
        return json
    }

    fun login(username: String, password: String): JSONObject =
        request("POST", "/api/login", JSONObject().put("username", username).put("password", password).put("kind", "app"))

    /** Asked once after the first sign-in: the number of the SIM in this phone. */
    fun registerMobile(mobile: String): JSONObject = request("POST", "/api/app/mobile", JSONObject().put("mobile", mobile))

    fun bootstrap(): JSONObject = request("GET", "/api/app/bootstrap")

    fun saveContact(phone: String, name: String, oldPhone: String? = null): JSONObject =
        request("POST", "/api/app/customers", JSONObject().put("phone", phone).put("name", name).apply { if (oldPhone != null) put("oldPhone", oldPhone) })

    fun deleteContact(phone: String): JSONObject =
        request("DELETE", "/api/app/customers/" + java.net.URLEncoder.encode(phone, "UTF-8"))

    fun recordings(): JSONObject = request("GET", "/api/app/recordings", null, 20000)

    /** Downloads a file from the switch into `out`. */
    fun download(path: String, out: java.io.File) {
        val conn = URL(store.server + path).openConnection() as HttpURLConnection
        conn.connectTimeout = 10000
        conn.readTimeout = 60000
        store.token?.let { conn.setRequestProperty("Authorization", "Bearer $it") }
        val status = conn.responseCode
        if (status !in 200..299) {
            val text = conn.errorStream?.bufferedReader()?.use { it.readText() } ?: ""
            conn.disconnect()
            throw ApiException(status, try { JSONObject(text).optString("error") } catch (e: Exception) { "" }.ifEmpty { "Server error $status" })
        }
        val tmp = java.io.File(out.parentFile, out.name + ".part")
        conn.inputStream.use { input -> tmp.outputStream().use { input.copyTo(it) } }
        conn.disconnect()
        tmp.renameTo(out)
    }

    fun ping(): JSONObject = request("POST", "/api/app/ping", JSONObject(), 10000)

    fun setStatus(status: String): JSONObject = request("POST", "/api/app/status", JSONObject().put("status", status))

    fun callback(customer: String): JSONObject = request("POST", "/api/app/call", JSONObject().put("customer", customer), 20000)

    fun callColleague(id: Int): JSONObject = request("POST", "/api/app/call", JSONObject().put("staff_id", id), 20000)
    fun people(): JSONArray = request("GET", "/api/app/people").getJSONArray("people")
    fun chats(): JSONObject = request("GET", "/api/app/chat")
    fun openChat(staffId: Int): Int = request("POST", "/api/app/chat/open", JSONObject().put("staff_id", staffId)).getInt("id")
    fun chat(id: Int, before: Int = 0, after: Int = 0): JSONObject = request("GET", "/api/app/chat/$id?before=$before&after=$after")
    fun send(id: Int, text: String, nonce: String, team: String = ""): JSONObject =
        request("POST", "/api/app/chat/$id", JSONObject().put("text", text).put("nonce", nonce).put("team", team))
    /** Comes back as soon as there is a message newer than `since`, or after `seconds`. */
    fun waitChat(since: Int, seconds: Int, background: Boolean = false): JSONObject =
        request("GET", "/api/app/chat/wait?since=$since&seconds=$seconds", null, (seconds + 15) * 1000, background)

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
