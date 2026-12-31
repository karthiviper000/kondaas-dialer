package com.kondaas.dialer

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import org.json.JSONObject
import kotlin.concurrent.thread

/** Keeps the open screens up to date: one waiting request that the switch answers when anything changes. */
object ChatHub {
    var unread = 0; private set
    /** The chat on the screen right now; it needs no notification. */
    @Volatile var openChat = 0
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
        var since = 0; var rev = 0L; var inv = 0; var first = true
        while (mine == round && store.signedIn) {
            try {
                val r = Api(store).waitChat(since, if (first) 0 else 25, rev = if (first) 0 else rev, inv = inv)
                if (mine != round) return@thread
                val news = r.getInt("last") > since || r.optLong("rev") != rev || r.optInt("inv") > inv
                since = r.getInt("last"); rev = r.optLong("rev"); inv = r.optInt("inv"); first = false
                ui.post { val n = r.getInt("unread"); val changed = n != unread; unread = n; if (news || changed) listeners.toList().forEach { it() } }
            } catch (e: ApiException) { if (e.status == 401) return@thread; Thread.sleep(8000) } catch (_: Exception) { Thread.sleep(4000) }
        }
    }

    // ---------- notifications ----------
    private const val CHANNEL = "chat"; private const val QUIET = "listening"
    const val REPLY = "reply_text"
    private fun nm(c: Context) = c.getSystemService(NotificationManager::class.java).also {
        it.createNotificationChannel(NotificationChannel(CHANNEL, "Chat messages", NotificationManager.IMPORTANCE_HIGH))
        it.createNotificationChannel(NotificationChannel(QUIET, "Connected for messages", NotificationManager.IMPORTANCE_MIN).apply { setShowBadge(false) })
    }
    fun clearNotice(c: Context, chat: Int) = nm(c).cancel("chat", chat)

    fun ongoing(c: Context) = NotificationCompat.Builder(c, QUIET.also { nm(c) }).setSmallIcon(R.drawable.ic_chat).setContentTitle("Connected for messages")
        .setContentText("You can hide this in the phone's notification settings.").setOngoing(true).setShowWhen(false).setPriority(NotificationCompat.PRIORITY_MIN)
        .setContentIntent(PendingIntent.getActivity(c, 1, Intent(c, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)).build()

    fun notice(c: Context, r: JSONObject) {
        val news = r.optJSONArray("news") ?: return
        val nm = nm(c); val done = mutableSetOf<Int>()
        for (i in 0 until news.length()) {
            val o = news.getJSONObject(i); val chat = o.optInt("chat")
            if (!done.add(chat) || (chat != 0 && chat == openChat)) continue
            // Several new messages of one chat go into one notification, oldest first.
            val lines = (0 until news.length()).map { news.getJSONObject(it) }.filter { it.optInt("chat") == chat }.reversed()
            val dm = o.optString("kind") == "dm"
            val open = PendingIntent.getActivity(c, 100 + chat, Intent(c, MainActivity::class.java).putExtra("tab", MainActivity.TAB_CHAT).putExtra("openChat", chat).putExtra("openName", o.optString("name")).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val text = lines.joinToString("\n") { if (dm || chat == 0) it.optString("text") else it.optString("title").substringAfter(": ") + ": " + it.optString("text") }
            val b = NotificationCompat.Builder(c, CHANNEL).setSmallIcon(R.drawable.ic_chat).setContentTitle(if (chat == 0 || dm) o.optString("title") else o.optString("name"))
                .setContentText(text.substringAfterLast('\n')).setStyle(NotificationCompat.BigTextStyle().bigText(text)).setContentIntent(open).setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH).setCategory(NotificationCompat.CATEGORY_MESSAGE).setNumber(r.optInt("unread"))
            if (chat != 0 && o.optString("kind") != "news") {
                val pi = PendingIntent.getForegroundService(c, 100 + chat, Intent(c, ChatService::class.java).setAction("reply").putExtra("chat", chat), PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
                b.addAction(NotificationCompat.Action.Builder(R.drawable.ic_send, "Reply", pi).addRemoteInput(RemoteInput.Builder(REPLY).setLabel("Message").build()).setAllowGeneratedReplies(true).build())
            }
            try { nm.notify("chat", chat, b.build()) } catch (_: SecurityException) { }
        }
    }

    @Volatile private var callSeen = 0L
    /** Asks once and notifies; used by the service and by the back-up job. */
    fun poll(c: Context, store: Store, seconds: Int) {
        val r = Api(store).waitChat(store.chatSeen, seconds, background = true, inv = store.inviteSeen, call = callSeen)
        r.optJSONObject("call")?.let { callSeen = it.optLong("id"); CallCard.coming(it) }
        val fresh = r.getInt("last") > store.chatSeen || r.optInt("inv") > store.inviteSeen
        store.chatSeen = maxOf(store.chatSeen, r.getInt("last")); store.inviteSeen = maxOf(store.inviteSeen, r.optInt("inv"))
        if (fresh) notice(c, r)
    }

    fun schedule(c: Context) {
        val js = c.getSystemService(JobScheduler::class.java)
        if (js.getPendingJob(7) == null) js.schedule(JobInfo.Builder(7, ComponentName(c, ChatJob::class.java)).setPeriodic(15 * 60_000L).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).build())
    }
    fun startService(c: Context) {
        val s = Store(c)
        if (s.signedIn && s.instant) try { ContextCompat.startForegroundService(c, Intent(c, ChatService::class.java)) } catch (_: Exception) { /* not allowed right now; the job tries again */ }
    }
}

/** Holds one quiet connection to the switch so messages arrive at once, also when the app is closed. No Google service needed. */
class ChatService : Service() {
    @Volatile private var round = 0
    private lateinit var store: Store
    private val net = object : ConnectivityManager.NetworkCallback() { override fun onAvailable(n: Network) = listen() } // new network: connect again at once
    override fun onBind(i: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        store = Store(this)
        if (Build.VERSION.SDK_INT >= 34) startForeground(21, ChatHub.ongoing(this), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE) else startForeground(21, ChatHub.ongoing(this))
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(net)
    }
    override fun onStartCommand(i: Intent?, flags: Int, id: Int): Int {
        if (!store.signedIn || !store.instant) { stopSelf(); return START_NOT_STICKY }
        if (i?.action == "reply") {
            val chat = i.getIntExtra("chat", 0); val text = RemoteInput.getResultsFromIntent(i)?.getCharSequence(ChatHub.REPLY)?.toString()?.trim().orEmpty()
            if (text.isNotEmpty()) thread {
                val nonce = java.util.UUID.randomUUID().toString()
                val ok = (1..3).any { try { Api(store).send(chat, text, nonce); Api(store).chat(chat); true } catch (_: Exception) { Thread.sleep(2000); false } }
                if (ok) ChatHub.clearNotice(this, chat) else ChatHub.notice(this, JSONObject().put("news", org.json.JSONArray().put(JSONObject().put("chat", chat).put("kind", "dm").put("title", "Reply not sent").put("text", "Open the chat and try again: $text"))))
            }
        }
        if (round == 0) listen()
        return START_STICKY
    }
    @Synchronized private fun listen() {
        val mine = ++round
        thread {
            val lock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "kondaas:chat")
            var pause = 3000L
            while (mine == round && store.signedIn && store.instant) {
                try {
                    val t = System.currentTimeMillis()
                    ChatHub.poll(this, store, 110); pause = 3000L
                    lock.acquire(3000L)
                    if (System.currentTimeMillis() - t < 400) Thread.sleep(400)
                } catch (e: ApiException) { if (e.status == 401) break; Thread.sleep(15_000) } catch (_: Exception) { Thread.sleep(pause); pause = (pause * 2).coerceAtMost(120_000) }
            }
            if (mine == round) stopSelf()
        }
    }
    override fun onDestroy() { round++; try { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(net) } catch (_: Exception) { }; super.onDestroy() }
}

/** After a restart of the phone or an app update. */
class BootReceiver : BroadcastReceiver() { override fun onReceive(c: Context, i: Intent) { if (i.action == Intent.ACTION_BOOT_COMPLETED || i.action == Intent.ACTION_MY_PACKAGE_REPLACED) ChatHub.startService(c) } }

/** Back-up: about every 15 minutes, in case the phone stopped the service. */
class ChatJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        val store = Store(this)
        if (!store.signedIn) return false
        thread {
            ChatHub.startService(this)
            try { ChatHub.poll(this, store, 0) } catch (_: Exception) { }
            jobFinished(params, false)
        }
        return true
    }
    override fun onStopJob(params: JobParameters) = false
}
