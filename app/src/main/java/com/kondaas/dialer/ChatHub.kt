package com.kondaas.dialer

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import kotlin.concurrent.thread

/** Listens for new chat messages while the app is open: one waiting request that the switch answers at once. */
object ChatHub {
    var unread = 0; private set
    private val listeners = mutableSetOf<() -> Unit>()
    private val ui = Handler(Looper.getMainLooper())
    @Volatile private var round = 0

    /** Main thread only. Call from onResume / onPause. */
    fun add(context: Context, l: () -> Unit) {
        val first = listeners.isEmpty()
        listeners += l
        if (first) listen(Store(context), ++round)
    }
    fun remove(l: () -> Unit) { listeners -= l; if (listeners.isEmpty()) round++ }

    private fun listen(store: Store, mine: Int) = thread {
        var since = 0; var first = true
        while (mine == round && store.signedIn) {
            try {
                val r = Api(store).waitChat(since, if (first) 0 else 25)
                if (mine != round) return@thread
                val news = r.getInt("last") > since; since = r.getInt("last"); first = false
                store.chatSeen = maxOf(store.chatSeen, since)
                ui.post { val n = r.getInt("unread"); val changed = n != unread; unread = n; if (news || changed) listeners.toList().forEach { it() } }
            } catch (e: ApiException) { if (e.status == 401) return@thread; Thread.sleep(8000) } catch (_: Exception) { Thread.sleep(5000) }
        }
    }

    // ---------- while the app is closed ----------
    private const val CHANNEL = "chat"
    fun schedule(c: Context) {
        val js = c.getSystemService(JobScheduler::class.java)
        if (js.getPendingJob(7) == null) js.schedule(JobInfo.Builder(7, ComponentName(c, ChatJob::class.java)).setPeriodic(15 * 60_000L).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).build())
    }
    fun clearNotice(c: Context) = c.getSystemService(NotificationManager::class.java).cancel(20)

    fun notice(c: Context, r: JSONObject) {
        val news = r.optJSONArray("news") ?: return
        if (news.length() == 0) return
        val nm = c.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Chat messages", NotificationManager.IMPORTANCE_HIGH))
        val o = news.getJSONObject(0); val n = r.optInt("unread")
        val open = PendingIntent.getActivity(c, 0, Intent(c, MainActivity::class.java).putExtra("tab", MainActivity.TAB_CHAT).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val b = NotificationCompat.Builder(c, CHANNEL).setSmallIcon(R.drawable.ic_chat).setContentTitle(o.optString("title"))
            .setContentText(o.optString("text")).setStyle(NotificationCompat.BigTextStyle().bigText(o.optString("text")))
            .setSubText(if (n > 1) "$n unread" else null).setContentIntent(open).setAutoCancel(true)
        try { nm.notify(20, b.build()) } catch (_: SecurityException) { }
    }
}

/** About every 15 minutes, Android lets the closed app look for new messages. */
class ChatJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        val store = Store(this)
        if (!store.signedIn) return false
        thread {
            try {
                val r = Api(store).waitChat(store.chatSeen, 0, background = true)
                if (r.getInt("last") > store.chatSeen) { store.chatSeen = r.getInt("last"); ChatHub.notice(this, r) }
            } catch (_: Exception) { }
            jobFinished(params, false)
        }
        return true
    }
    override fun onStopJob(params: JobParameters) = false
}
