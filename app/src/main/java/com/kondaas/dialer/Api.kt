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
    /**
     * Where the office switch may be, until it is hosted on a domain. These are the PC's addresses as the
     * switch prints them; only the one on the office network will answer, the app finds it by itself.
     */
    val KNOWN_SWITCHES = listOf(
        "http://192.168.3.51:8080",
        "http://192.168.3.11:8080",
        "http://192.168.201.1:8080",
        "http://192.168.211.1:8080",
        "http://172.18.160.1:8080",
        "http://169.254.251.2:8080",
    )

    fun candidates(current: String): List<String> =
        (listOf(current.trimEnd('/')).filter { it.startsWith("http") } + KNOWN_SWITCHES).distinct()

    /** Tries all addresses at once (over Wi-Fi when connected); returns the first that answers. Background thread only. */
    fun findServer(context: Context, list: List<String>): String? {
        val wifi = wifiNetwork(context)
        val result = java.util.concurrent.atomic.AtomicReference<String?>(null)
        val latch = java.util.concurrent.CountDownLatch(1)
        val left = java.util.concurrent.atomic.AtomicInteger(list.size)
        for (base in list) {
            Thread {
                try {
                    val u = URL("$base/api/me")
                    val c = (if (wifi != null) wifi.openConnection(u) else u.openConnection()) as HttpURLConnection
                    c.connectTimeout = 2500
                    c.readTimeout = 2500
                    val code = c.responseCode // 200 or 401 both mean "this is the switch"
                    c.disconnect()
                    if (code in 200..499 && result.compareAndSet(null, base)) latch.countDown()
                } catch (_: Exception) {
                } finally {
                    if (left.decrementAndGet() == 0) latch.countDown()
                }
            }.start()
        }
        latch.await(4, java.util.concurrent.TimeUnit.SECONDS)
        return result.get() ?: scanWifi(context)
    }

    /**
     * Last resort when the office PC's address changed: try every address on this phone's Wi-Fi network
     * (x.x.x.1–254) on port 8080 and keep the one that answers like the switch (~3 s).
     */
    fun scanWifi(context: Context, port: Int = 8080): String? {
        val wifi = wifiNetwork(context) ?: return null
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val mine = cm.getLinkProperties(wifi)?.linkAddresses?.map { it.address }
            ?.firstOrNull { it is java.net.Inet4Address }?.hostAddress ?: return null
        val prefix = mine.substringBeforeLast('.')
        val pool = java.util.concurrent.Executors.newFixedThreadPool(48)
        val found = java.util.concurrent.atomic.AtomicReference<String?>(null)
        try {
            val jobs = (1..254).map { i ->
                pool.submit {
                    if (found.get() != null) return@submit
                    val base = "http://$prefix.$i:$port"
                    try {
                        val c = wifi.openConnection(URL("$base/api/me")) as HttpURLConnection
                        c.connectTimeout = 600
                        c.readTimeout = 800
                        val code = c.responseCode
                        val body = (if (code < 400) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
                        c.disconnect()
                        // The switch answers /api/me with JSON ("Please sign in" or the user).
                        if (code in 200..499 && body.trimStart().startsWith("{")) found.compareAndSet(null, base)
                    } catch (_: Exception) {
                    }
                }
            }
            val until = System.currentTimeMillis() + 6000
            for (j in jobs) {
                if (found.get() != null) break
                try { j.get(maxOf(1, until - System.currentTimeMillis()), java.util.concurrent.TimeUnit.MILLISECONDS) } catch (_: Exception) {}
            }
        } finally {
            pool.shutdownNow()
        }
        return found.get()
    }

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

    /** Sends the request; if the switch can't be reached at the saved address, looks for it on the built-in list once. */
    fun request(method: String, path: String, body: JSONObject? = null, timeoutMs: Int = 8000): JSONObject = try {
        requestOnce(method, path, body, timeoutMs)
    } catch (e: java.io.IOException) {
        val found = Net.findServer(store.context, Net.candidates(store.server)) ?: throw e
        if (found == store.server) throw e
        store.server = found
        requestOnce(method, path, body, timeoutMs)
    }

    private fun requestOnce(method: String, path: String, body: JSONObject?, timeoutMs: Int): JSONObject {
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
        // Lets the dashboard show which phones are connected, how, and on which app version.
        conn.setRequestProperty("X-App-Version", BuildConfig.VERSION_NAME)
        conn.setRequestProperty("X-Device", "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}")
        conn.setRequestProperty("X-Android", android.os.Build.VERSION.RELEASE)
        conn.setRequestProperty("X-Network", if (wifi != null) "Wi-Fi" else "Mobile data")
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

    /** First sign-in on this phone: own mobile number + one-time setup code from IT. */
    fun register(mobile: String, code: String): JSONObject =
        request("POST", "/api/login", JSONObject().put("mobile", mobile).put("code", code).put("kind", "app"))

    fun bootstrap(): JSONObject = request("GET", "/api/app/bootstrap")

    fun saveContact(phone: String, name: String, oldPhone: String? = null): JSONObject =
        request("POST", "/api/app/customers", JSONObject().put("phone", phone).put("name", name).apply { if (oldPhone != null) put("oldPhone", oldPhone) })

    fun deleteContact(phone: String): JSONObject =
        request("DELETE", "/api/app/customers/" + java.net.URLEncoder.encode(phone, "UTF-8"))

    fun recordings(): JSONObject = request("GET", "/api/app/recordings", null, 15000)

    /** Downloads a file from the switch (over Wi-Fi when connected) into `out`. */
    fun download(path: String, out: java.io.File) {
        fun once() {
            val url = URL(store.server + path)
            val wifi = Net.wifiNetwork(store.context)
            val conn = (if (wifi != null) wifi.openConnection(url) else url.openConnection()) as HttpURLConnection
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
        try { once() } catch (e: java.io.IOException) {
            val found = Net.findServer(store.context, Net.candidates(store.server)) ?: throw e
            if (found == store.server) throw e
            store.server = found
            once()
        }
    }

    fun ping(): JSONObject = request("POST", "/api/app/ping", JSONObject(), 5000)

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
