package com.kondaas.dialer

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.LinearLayout
import androidx.core.app.NotificationCompat
import org.json.JSONObject

/**
 * Who is really calling. The phone's own ringing screen can only show the company number, so this card with the
 * customer's number lies on top of it (and in a notification, when showing over other apps isn't allowed).
 */
object CallCard {
    private val ui = Handler(Looper.getMainLooper())
    @Volatile private var call: JSONObject? = null
    @Volatile private var gotAt = 0L
    private var view: View? = null
    private var shown = 0L

    fun allowed(c: Context) = Settings.canDrawOverlays(c)

    /** The switch tells who is about to ring this phone. */
    fun coming(o: JSONObject?) { if (o != null && o.optLong("id") != call?.optLong("id")) { call = o; gotAt = System.currentTimeMillis() } }
    /** Only a fresh one: it belongs to the call that rings now. */
    fun current(): JSONObject? = call?.takeIf { System.currentTimeMillis() - gotAt < 60_000 }

    fun title(o: JSONObject): String = when {
        o.optBoolean("colleague") -> o.optString("name")
        o.isNull("number") -> "Number hidden"
        else -> pretty(o.optString("number"))
    }
    private fun name(o: JSONObject, store: Store) = if (o.optBoolean("colleague")) null else (store.customerName(o.optString("number")) ?: o.optString("name").takeIf { !o.isNull("name") && it.isNotBlank() })
    private fun pretty(n: String): String { val d = Phone.last10(n); return if (d.length == 10) "${d.take(5)} ${d.drop(5)}" else n }

    fun show(c: Context, o: JSONObject) = ui.post {
        val id = o.optLong("id"); if (id == shown) return@post
        shown = id
        val store = Store(c); val who = name(o, store)
        val kind = if (o.optBoolean("colleague")) "Colleague calling" else "Customer calling"
        val over = allowed(c) && card(c, kind, title(o), who, pretty(o.optString("line")))
        notice(c, title(o) + (who?.let { " · $it" } ?: ""), "$kind your company number ${pretty(o.optString("line"))}", loud = !over)
        if (!o.isNull("number")) store.addRecent(JSONObject().put("customer", o.optString("number")).put("direction", "inbound").put("method", "switch").put("startedAt", java.time.Instant.now().toString()).put("name", who ?: ""))
    }

    private fun card(c: Context, kind: String, big: String, who: String?, line: String): Boolean {
        close(c)
        val store = Store(c); Pal.load(store)
        val box = Ui.hbox(c).apply { background = Ui.rounded(0xFF12263A.toInt(), Ui.dp(c, 20).toFloat(), 0xFF3FD0A8.toInt(), Ui.dp(c, 2)); setPadding(Ui.dp(c, 20), Ui.dp(c, 14), Ui.dp(c, 6), Ui.dp(c, 16)); elevation = Ui.dp(c, 12).toFloat() }
        box.addView(Ui.vbox(c).apply {
            addView(Ui.text(c, kind, 13f, 0xFF7EF0C8.toInt(), true))
            addView(Ui.text(c, big, 28f, Color.WHITE, true).apply { maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END })
            if (who != null) addView(Ui.text(c, who, 18f, Color.WHITE).apply { maxLines = 2 })
            addView(Ui.text(c, "Called your company number $line", 12.5f, 0xFFB9C8D8.toInt()).apply { setPadding(0, Ui.dp(c, 4), 0, 0) })
        }, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        box.addView(Ui.text(c, "✕", 20f, 0xFFB9C8D8.toInt()).apply { gravity = Gravity.CENTER; contentDescription = "Close"; setOnClickListener { close(c) } }, LinearLayout.LayoutParams(Ui.dp(c, 48), Ui.dp(c, 48)).apply { gravity = Gravity.TOP })
        @Suppress("DEPRECATION")
        val p = WindowManager.LayoutParams(c.resources.displayMetrics.widthPixels - Ui.dp(c, 28), ViewGroup.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT)
        // Under the pop-up with Answer, above the buttons of the full ringing screen.
        p.gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL; p.y = (c.resources.displayMetrics.heightPixels * .36f).toInt()
        return try { c.getSystemService(WindowManager::class.java).addView(box, p); view = box; true } catch (_: Exception) { false }
    }
    private fun close(c: Context) { view?.let { try { c.getSystemService(WindowManager::class.java).removeView(it) } catch (_: Exception) { } }; view = null }

    /** Answered: the card goes away after a few seconds, the notification keeps the number. */
    fun answered(c: Context) { ui.postDelayed({ close(c) }, 6000) }
    fun ended(c: Context) = ui.post { close(c); if (shown != 0L) { call = null; shown = 0; c.getSystemService(NotificationManager::class.java).cancel(1) } }

    fun notice(c: Context, title: String, text: String, loud: Boolean = true) {
        val nm = c.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel("calls", "Company calls", NotificationManager.IMPORTANCE_HIGH))
        nm.createNotificationChannel(NotificationChannel("calls-quiet", "Company call details", NotificationManager.IMPORTANCE_LOW))
        val b = NotificationCompat.Builder(c, if (loud) "calls" else "calls-quiet").setSmallIcon(android.R.drawable.sym_call_incoming).setContentTitle(title).setContentText(text)
            .setPriority(if (loud) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_LOW).setCategory(NotificationCompat.CATEGORY_CALL).setTimeoutAfter(3 * 3600_000L).build()
        try { nm.notify(1, b) } catch (_: SecurityException) { /* notifications not allowed */ }
    }
}
