package com.kondaas.dialer

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Color
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.core.content.ContextCompat
import com.google.android.material.bottomnavigation.BottomNavigationView
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.concurrent.thread

class MainActivity : SizedActivity() {

    private lateinit var store: Store
    private lateinit var content: FrameLayout
    private lateinit var subtitle: TextView
    private lateinit var statusChip: TextView
    private val tabs = mutableMapOf<Int, View>()
    private var current = TAB_DIAL
    private var navView: BottomNavigationView? = null
    private var switching = false

    // Dial tab
    private lateinit var numberField: EditText
    private lateinit var matchView: TextView
    private lateinit var saveChip: TextView

    // Lists
    private lateinit var customersList: ListView
    private lateinit var customerSearch: EditText
    private lateinit var recentList: ListView
    private lateinit var recordingsList: ListView
    private lateinit var recordingsState: TextView
    private lateinit var recordingsProgress: ProgressBar
    private var recordings = JSONArray()
    private var player: MediaPlayer? = null
    private var playingId: String? = null

    // Call panel (shown over the screen while a tap-to-call runs)
    private lateinit var callPanel: FrameLayout
    private var callInProgress = false
    private var dialledAt = 0L

    private val statuses = listOf("available" to "Available", "busy" to "Busy", "on_leave" to "On leave", "offline" to "Offline")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(this)
        if (!store.signedIn) {
            startActivity(Intent(this, LoginActivity::class.java))
            finish()
            return
        }
        Pal.load(store)
        window.statusBarColor = Pal.primaryDark
        window.navigationBarColor = Pal.card
        setContentView(buildScreen())
        show(savedInstanceState?.getInt("tab") ?: intent.getIntExtra("tab", TAB_DIAL))
        askPermissions()
        ChatHub.schedule(this)
        colleagueCall(intent)
        openFromNotice(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt("tab", current)
    }

    override fun onResume() {
        super.onResume()
        if (!::store.isInitialized || !store.signedIn) return
        // Back from the phone's call screen.
        if (dialledAt > 0 && System.currentTimeMillis() - dialledAt > 1500) {
            dialledAt = 0
            panelDone()
        }
        refreshHeader()
        refreshLists()
        beat.removeCallbacks(beatTask)
        beat.postDelayed(beatTask, 60_000)
        ChatHub.startService(this)
        ChatHub.add(this, onNews)
        if (current == TAB_CHAT) loadChats()
        thread {
            try {
                val b = Api(store).bootstrap()
                store.saveSession(b.put("token", store.token))
                Api(store).flushLog()
                val people = try { Api(store).people() } catch (_: Exception) { null }
                if (people != null) store.people = people
                runOnUiThread { refreshHeader(); refreshLists(); numberCheck(); askMobile(); askCard() }
            } catch (e: ApiException) {
                if (e.status == 401) runOnUiThread { signOut() }
            } catch (_: Exception) { /* switch not reachable right now; cached data stays */ }
        }
    }

    /** Once: may the app show the customer's number on top of the ringing screen? */
    private fun askCard(force: Boolean = false) {
        if (!force && (asking || isFinishing || !store.hasNumber || store.askedCard)) return
        if (CallCard.allowed(this)) { if (force) toast("Already on. The customer's number shows when a company call rings."); return }
        store.askedCard = true; asking = true
        AlertDialog.Builder(this).setTitle("See which customer is calling?").setMessage("On company calls your phone can only show the company number. This app can show the customer's number and name on top of the ringing screen.\n\nOn the next page, find Kondaas Dialer and turn it on.")
            .setPositiveButton("Continue") { _, _ -> try { startActivity(Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName"))) } catch (_: Exception) { openAppSettings(this) } }
            .setNegativeButton("Not now", null).setOnDismissListener { asking = false }.show()
    }

    /** First time only: which SIM is in this phone? The switch needs it to recognise this phone's calls. */
    private var asking = false
    private fun askMobile() {
        val u = store.user
        fun has(k: String) = !u.isNull(k) && u.optString(k).isNotBlank()
        if (asking || isFinishing || has("mobile") || !has("vonage_number")) return
        asking = true
        val field = EditText(this).apply { hint = "10-digit mobile number"; inputType = android.text.InputType.TYPE_CLASS_PHONE; maxLines = 1 }
        val box = FrameLayout(this).apply { setPadding(Ui.dp(context, 22), Ui.dp(context, 8), Ui.dp(context, 22), 0); addView(field) }
        val d = AlertDialog.Builder(this).setTitle("Your mobile number")
            .setMessage("Enter the number of the SIM in this phone. It is asked only once. Customers never see it.")
            .setView(box).setPositiveButton("Save", null).setNegativeButton("Later", null).create()
        d.setOnDismissListener { asking = false }
        d.show()
        val save = d.getButton(AlertDialog.BUTTON_POSITIVE)
        save.setOnClickListener {
            val n = Phone.last10(field.text.toString())
            if (n.length != 10 || n[0] !in '6'..'9') { field.error = "Enter a 10-digit mobile number"; return@setOnClickListener }
            save.isEnabled = false
            thread {
                try {
                    store.user = Api(store).registerMobile(n).getJSONObject("user")
                    runOnUiThread { d.dismiss(); refreshHeader(); toast("Saved. You can call now.") }
                } catch (e: Exception) {
                    runOnUiThread { save.isEnabled = true; field.error = if (e is ApiException) e.message else "No connection. Try again" }
                }
            }
        }
    }

    // Check in with the switch every minute while the app is open, so the dashboard shows this phone online.
    private val beat = Handler(Looper.getMainLooper())
    private val beatTask = object : Runnable {
        override fun run() {
            thread {
                try {
                    val r = Api(store).ping()
                    // The number arrived (or was taken away): fetch everything again and show the right page.
                    if (r.has("number") && !r.isNull("number") != store.hasNumber) runOnUiThread { onResume() }
                } catch (_: Exception) {}
            }
            beat.postDelayed(this, 60_000)
        }
    }

    override fun onPause() {
        super.onPause()
        beat.removeCallbacks(beatTask)
        ChatHub.remove(onNews)
    }

    override fun onDestroy() {
        player?.release()
        super.onDestroy()
    }

    // ================================================================ layout

    /** Has a company number; without one the dial pad is a waiting page and only chat is open. */
    private var ready = true

    private fun buildScreen(): View {
        val c = this
        ready = store.hasNumber
        val outer = FrameLayout(c)
        val root = Ui.vbox(c).apply { setBackgroundColor(Pal.bg) }

        // Winter night: the sky is drawn behind everything
        if (Pal.t.snow && ready) { outer.addView(WinterView(c)); root.setBackgroundColor(Color.TRANSPARENT) }
        val headerFrame = FrameLayout(c).apply { setBackgroundColor(if (Pal.t.snow && ready) Color.TRANSPARENT else Pal.header) }
        val header = Ui.hbox(c).apply { setPadding(Ui.dp(c, 20), Ui.dp(c, 18), Ui.dp(c, 8), Ui.dp(c, 16)) }
        val titles = Ui.vbox(c)
        val title = Ui.hbox(c)
        title.addView(Ui.text(c, "KONDAAS", 20f, Color.WHITE, true).apply { letterSpacing = 0.1f })
        title.addView(Ui.text(c, "  Dialer", 20f, 0xCCFFFFFF.toInt()))
        titles.addView(title)
        subtitle = Ui.text(c, "", 13f, 0xCCFFFFFF.toInt())
        titles.addView(subtitle)
        header.addView(titles, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        statusChip = Ui.text(c, "", 12f, Color.WHITE, true).apply {
            setPadding(Ui.dp(c, 12), Ui.dp(c, 6), Ui.dp(c, 12), Ui.dp(c, 6))
            setOnClickListener { pickStatus() }
        }
        header.addView(statusChip)
        header.addView(Ui.icon(c, R.drawable.ic_more, Color.WHITE).apply {
            contentDescription = "Settings"
            setPadding(Ui.dp(c, 10), Ui.dp(c, 10), Ui.dp(c, 10), Ui.dp(c, 10))
            layoutParams = LinearLayout.LayoutParams(Ui.dp(c, 44), Ui.dp(c, 44))
            setOnClickListener { settingsMenu() }
        })
        headerFrame.addView(header)
        root.addView(headerFrame)

        content = FrameLayout(c)
        root.addView(content, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        tabs.clear()
        if (ready) {
            tabs[TAB_DIAL] = buildDialTab()
            tabs[TAB_CUSTOMERS] = buildCustomersTab()
            tabs[TAB_RECENT] = buildRecentTab()
            tabs[TAB_RECORDINGS] = buildRecordingsTab()
        } else tabs[TAB_DIAL] = buildWaitingPage()
        tabs[TAB_CHAT] = buildChatTab()
        tabs.values.forEach { it.visibility = View.GONE; content.addView(it) }

        val nav = BottomNavigationView(c).apply {
            setBackgroundColor(Pal.card)
            menu.add(0, TAB_DIAL, 0, if (ready) "Dial" else "My number").setIcon(R.drawable.ic_dialpad)
            if (ready) {
                menu.add(0, TAB_CUSTOMERS, 1, "Contacts").setIcon(R.drawable.ic_people)
                menu.add(0, TAB_RECENT, 2, "Recent").setIcon(R.drawable.ic_history)
                menu.add(0, TAB_RECORDINGS, 3, "Recordings").setIcon(R.drawable.ic_mic)
            }
            menu.add(0, TAB_CHAT, 4, "Chat").setIcon(R.drawable.ic_chat)
            labelVisibilityMode = com.google.android.material.navigation.NavigationBarView.LABEL_VISIBILITY_LABELED
            itemIconTintList = ColorStateList(arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()), intArrayOf(Pal.primary, Pal.muted))
            itemTextColor = itemIconTintList
            itemActiveIndicatorColor = ColorStateList.valueOf((Pal.primary and 0x00FFFFFF) or 0x22000000)
            setOnItemSelectedListener { show(it.itemId); true }
            elevation = Ui.dp(c, 8).toFloat()
        }
        navView = nav
        root.addView(nav)
        outer.addView(root)

        callPanel = FrameLayout(c).apply { visibility = View.GONE; setBackgroundColor(0x99000000.toInt()); isClickable = true }
        outer.addView(callPanel, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        return outer
    }

    private fun show(want: Int) {
        if (switching) return
        val tab = if (want in tabs) want else TAB_DIAL
        current = tab
        tabs.forEach { (k, v) ->
            if (k == tab) { v.visibility = View.VISIBLE; v.alpha = 0f; v.animate().alpha(1f).setDuration(180).start() } else v.visibility = View.GONE
        }
        if (navView?.selectedItemId != tab) { switching = true; navView?.selectedItemId = tab; switching = false }
        if (tab == TAB_RECORDINGS && recordings.length() == 0) loadRecordings()
        if (tab == TAB_RECENT || tab == TAB_CUSTOMERS) refreshLists()
        if (tab == TAB_CHAT) { loadChats(); askBattery() }
    }

    // ================================================================ chat tab

    private lateinit var chatList: ListView
    private lateinit var chatSearch: EditText
    private var chats = JSONObject()
    private lateinit var storyRow: LinearLayout
    private fun editAbout() = People.about(this, store, if (chats.isNull("about")) "" else chats.optString("about")) { loadChats(); toast("Status saved") }

    private fun drawStories(all: JSONArray) {
        storyRow.removeAllViews()
        fun one(name: String, face: String, ring: Int?, go: () -> Unit) = storyRow.addView(Ui.vbox(this).apply {
            gravity = Gravity.CENTER_HORIZONTAL; contentDescription = "Story: $name"
            addView(FrameLayout(context).apply { setPadding(Ui.dp(context, 4), Ui.dp(context, 4), Ui.dp(context, 4), Ui.dp(context, 4)); background = Ui.circle(0).apply { setStroke(Ui.dp(context, 2), ring ?: Pal.line) }; addView(if (ring == null && face == "+") Ui.text(context, "+", 24f, Pal.primary, true).apply { gravity = Gravity.CENTER; background = Ui.circle(Pal.card) } else Ui.avatar(context, face, 48), FrameLayout.LayoutParams(Ui.dp(context, 48), Ui.dp(context, 48))) }, LinearLayout.LayoutParams(Ui.dp(context, 56), Ui.dp(context, 56)))
            addView(Ui.text(context, name, 11.5f, Pal.muted).apply { gravity = Gravity.CENTER; maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END; setPadding(0, Ui.dp(context, 3), 0, 0) }, Ui.lp())
            setOnClickListener { go() }
        }, LinearLayout.LayoutParams(Ui.dp(this, 66), ViewGroup.LayoutParams.WRAP_CONTENT))
        one("Add story", "+", null) { startActivity(Intent(this, StoryActivity::class.java)) }
        for (i in 0 until all.length()) { val o = all.getJSONObject(i); val it = o.getJSONArray("items"); val seen = (0 until it.length()).all { k -> it.getJSONObject(k).optBoolean("seen") }
            one(if (o.optBoolean("mine")) "You" else o.optString("name").substringBefore(' '), o.optString("name"), if (seen) Pal.line else Pal.primary) { startActivity(Intent(this, StoryActivity::class.java).putExtra("stories", all.toString()).putExtra("at", i)) } }
    }
    private fun answer(id: Int, yes: Boolean, name: String) = thread { try { Api(store).post("/api/app/groups/$id/answer", JSONObject().put("yes", yes)); runOnUiThread { ChatHub.clearNotice(this, 0); if (yes) ChatActivity.open(this, id, name) else loadChats() } } catch (e: Exception) { runOnUiThread { toast(if (e is ApiException) e.message ?: "" else "No connection. Try again."); loadChats() } } }
    private val onNews: () -> Unit = {
        badge()
        if (current == TAB_CHAT) loadChats()
    }
    private fun badge() {
        val n = ChatHub.unread
        if (n > 0) navView?.getOrCreateBadge(TAB_CHAT)?.apply { number = n; backgroundColor = Pal.accent; badgeTextColor = 0xFF1C1206.toInt() } else navView?.removeBadge(TAB_CHAT)
    }

    private fun buildChatTab(): View {
        val c = this
        val box = Ui.vbox(c).apply { setPadding(Ui.dp(c, 14), Ui.dp(c, 12), Ui.dp(c, 14), 0) }
        chatSearch = EditText(c).apply {
            hint = "Find a colleague or team"
            setSingleLine(); setTextColor(Pal.ink); setHintTextColor(Pal.muted)
            background = Ui.rounded(Pal.card, Ui.dp(c, 24).toFloat(), Pal.line, Ui.dp(c, 1))
            setPadding(Ui.dp(c, 18), Ui.dp(c, 12), Ui.dp(c, 18), Ui.dp(c, 12))
            addTextChangedListener(object : TextWatcher {
                override fun afterTextChanged(s: Editable?) = drawChats()
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, d: Int) {}
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, d: Int) {}
            })
        }
        val row = Ui.hbox(c)
        row.addView(chatSearch, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        row.addView(Ui.text(c, "+", 24f, if (Pal.dark) 0xFF04261C.toInt() else Color.WHITE, true).apply {
            gravity = Gravity.CENTER; contentDescription = "New group, story or status"; background = Ui.pressable(Pal.primary, Ui.dp(c, 24).toFloat(), 0x44FFFFFF)
            setOnClickListener { AlertDialog.Builder(c).setItems(arrayOf("👥   New group", "✨   New story", "💬   Your status")) { _, i -> when (i) { 0 -> People.newGroup(c, store) { id, n -> ChatActivity.open(c, id, n) }; 1 -> startActivity(Intent(c, StoryActivity::class.java)); else -> editAbout() } }.show() }
        }, LinearLayout.LayoutParams(Ui.dp(c, 48), Ui.dp(c, 48)).apply { marginStart = Ui.dp(c, 8) })
        box.addView(row, Ui.lp())
        storyRow = Ui.hbox(c).apply { setPadding(Ui.dp(c, 2), Ui.dp(c, 10), Ui.dp(c, 2), Ui.dp(c, 2)) }
        box.addView(android.widget.HorizontalScrollView(c).apply { isHorizontalScrollBarEnabled = false; addView(storyRow) }, Ui.lp())
        chatList = ListView(c).apply { divider = null; setPadding(0, Ui.dp(c, 6), 0, Ui.dp(c, 8)); clipToPadding = false }
        box.addView(chatList, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        return box
    }

    private fun loadChats() = thread {
        try {
            val r = Api(store).chats()
            val s = Api(store).get("/api/app/stories").getJSONArray("stories")
            try { store.people = Api(store).people() } catch (_: Exception) { }
            runOnUiThread { if (!isDestroyed) { chats = r; drawStories(s); drawChats() } }
        } catch (e: Exception) { runOnUiThread { if (chats.length() == 0) drawChats() } }
    }

    /** Chats first, then everyone who has no chat yet. Searching looks through all of them. */
    private fun drawChats() {
        if (!::chatList.isInitialized) return
        val words = chatSearch.text.toString().trim().lowercase().split(" ").filter { it.isNotEmpty() }
        val all = store.people; val byId = (0 until all.length()).map { all.getJSONObject(it) }.associateBy { it.getInt("id") }
        val rows = mutableListOf<Pair<JSONObject?, JSONObject?>>() // chat, person
        val cs = chats.optJSONArray("chats") ?: JSONArray()
        fun hit(t: String) = words.all { t.lowercase().contains(it) }
        fun team(p: JSONObject?) = if (p == null || p.isNull("team")) "" else p.optString("team")
        val shown = mutableSetOf<Int>()
        val asks = chats.optJSONArray("invites") ?: JSONArray()
        if (words.isEmpty()) for (i in 0 until asks.length()) rows += asks.getJSONObject(i).put("kind", "ask") to null
        for (i in 0 until cs.length()) { val o = cs.getJSONObject(i); val p = byId[o.optInt("with")]; shown += o.optInt("with"); if (hit(o.optString("name") + " " + team(p))) rows += o to p }
        for (p in byId.values) if (p.getInt("id") !in shown && hit(p.optString("name") + " " + team(p))) rows += null to p
        val keep = chatList.firstVisiblePosition; val off = chatList.getChildAt(0)?.top ?: 0
        chatList.adapter = rowsAdapter(rows.size, if (words.isNotEmpty()) "Nobody by that name." else if (chats.length() == 0) "Loading… If this stays, check the phone's internet." else "No colleagues in the list yet.") { i, row ->
            val (chat, p) = rows[i]
            if (chat?.optString("kind") == "ask") {
                val id = chat.getInt("chat"); val n = chat.optString("name")
                row.addView(Ui.vbox(this).apply {
                    addView(Ui.text(context, n, 15f, Pal.ink, true)); addView(Ui.text(context, "${chat.optString("by")} invites you to this group", 13f, Pal.muted))
                    addView(Ui.hbox(context).apply {
                        setPadding(0, Ui.dp(context, 8), 0, 0)
                        addView(Ui.text(context, "Join", 14f, if (Pal.dark) 0xFF04261C.toInt() else Color.WHITE, true).apply { background = Ui.pressable(Pal.primary, Ui.dp(context, 20).toFloat()); setPadding(Ui.dp(context, 22), Ui.dp(context, 10), Ui.dp(context, 22), Ui.dp(context, 10)); setOnClickListener { answer(id, true, n) } })
                        addView(Ui.text(context, "Decline", 14f, Pal.muted, true).apply { setPadding(Ui.dp(context, 20), Ui.dp(context, 10), Ui.dp(context, 20), Ui.dp(context, 10)); setOnClickListener { answer(id, false, n) } })
                    })
                }, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
                return@rowsAdapter
            }
            val name = chat?.optString("name") ?: p!!.optString("name"); val last = chat?.optJSONObject("last")
            val sub = when {
                last != null -> (when (last.optString("state")) { "sent" -> "✓ "; "delivered" -> "✓✓ "; "read" -> "✓✓ Read · "; else -> "" }) + (if (last.optBoolean("sys")) "" else if (last.optBoolean("mine")) "You: " else if (chat.optString("kind") != "dm") last.optString("from") + ": " else "") + last.optString("text").replace('\n', ' ')
                chat?.optString("kind") == "news" -> "News for everyone appears here"
                chat?.optString("kind") == "team" -> "Your team's chat"
                p != null && !p.isNull("about") -> p.optString("about")
                else -> team(p).ifEmpty { if (p?.optString("role") == "admin") "IT" else "Say hello" }
            }
            val mark = when (chat?.optString("kind")) { "news" -> "📣"; "team" -> "👥"; "group" -> "💬"; else -> null }
            val face = FrameLayout(this)
            face.addView(Ui.avatar(this, name).apply { if (mark != null) { text = mark; background = Ui.circle(Pal.keyBg) } }, FrameLayout.LayoutParams(Ui.dp(this, 42), Ui.dp(this, 42)))
            if (p?.optBoolean("online") == true) face.addView(View(this).apply { background = Ui.rounded(0xFF22C55E.toInt(), Ui.dp(context, 7).toFloat(), Pal.card, Ui.dp(context, 2)) }, FrameLayout.LayoutParams(Ui.dp(this, 14), Ui.dp(this, 14), Gravity.BOTTOM or Gravity.END))
            row.addView(face)
            val texts = Ui.vbox(this).apply { setPadding(Ui.dp(context, 12), 0, Ui.dp(context, 8), 0) }
            val unread = chat?.optInt("unread") ?: 0
            texts.addView(Ui.text(this, name, 15f, Pal.ink, true).apply { maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END })
            texts.addView(Ui.text(this, sub, 13f, if (unread > 0) Pal.ink else Pal.muted).apply { maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END })
            row.addView(texts, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            if (last != null || unread > 0) row.addView(Ui.vbox(this).apply {
                gravity = Gravity.END
                if (last != null) addView(Ui.text(context, ago(last.optString("at")), 11f, Pal.muted).apply { maxLines = 1 }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
                if (unread > 0) addView(Ui.text(context, "$unread", 11f, 0xFF1C1206.toInt(), true).apply { background = Ui.rounded(Pal.accent, Ui.dp(context, 10).toFloat()); setPadding(Ui.dp(context, 7), Ui.dp(context, 1), Ui.dp(context, 7), Ui.dp(context, 1)) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = Ui.dp(context, 3) })
            })
            val callable = p != null && !p.isNull("call")
            if (callable) row.addView(roundButton(R.drawable.ic_call, Pal.call) { callColleague(p!!.getInt("id")) }.apply { contentDescription = "Call $name" })
            row.setOnClickListener {
                if (chat != null) ChatActivity.open(this, chat.getInt("id"), name, chat.optInt("with"), callable, chats.optJSONArray("teams"))
                else thread {
                    try { val id = Api(store).openChat(p!!.getInt("id")); runOnUiThread { ChatActivity.open(this, id, name, p.getInt("id"), callable) } }
                    catch (e: Exception) { runOnUiThread { toast(if (e is ApiException) e.message ?: "" else "No connection. Try again.") } }
                }
            }
        }
        if (keep > 0) chatList.setSelectionFromTop(keep, off)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.hasExtra("tab")) show(intent.getIntExtra("tab", TAB_DIAL))
        colleagueCall(intent)
        openFromNotice(intent)
    }
    private fun openFromNotice(i: Intent) {
        val id = i.getIntExtra("openChat", 0); if (id == 0) return
        i.removeExtra("openChat"); ChatActivity.open(this, id, i.getStringExtra("openName") ?: "")
    }
    /** Once: without this, Android stops the message connection while the phone sleeps. */
    private fun askBattery() {
        val pm = getSystemService(android.os.PowerManager::class.java)
        if (store.askedBattery || !store.instant || pm.isIgnoringBatteryOptimizations(packageName)) return
        store.askedBattery = true
        AlertDialog.Builder(this).setTitle("Get messages at once?").setMessage("Android will ask to let this app run in the background. Tap Allow, or messages arrive late while the phone sleeps.")
            .setPositiveButton("Continue") { _, _ -> try { startActivity(Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName"))) } catch (_: Exception) { openAppSettings(this) } }
            .setNegativeButton("Not now", null).show()
    }
    private fun colleagueCall(i: Intent) { val id = i.getIntExtra("callColleague", 0); if (id != 0) { i.removeExtra("callColleague"); callColleague(id) } }

    /** Through the switch like a customer call. Without an own company number: a normal call to the colleague's company number. */
    private fun callColleague(id: Int) {
        val all = store.people
        val p = (0 until all.length()).map { all.getJSONObject(it) }.firstOrNull { it.getInt("id") == id } ?: return
        val name = p.optString("name")
        if (p.optString("call") == "switch") { startCall("", name, id); return }
        AlertDialog.Builder(this).setTitle("Call $name?").setMessage("This is a normal call from your SIM to $name's company number. $name may see your own number.")
            .setPositiveButton("Call") { _, _ ->
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.CALL_PHONE) != PackageManager.PERMISSION_GRANTED) { askPermissions(); toast(getString(R.string.need_call_permission)) }
                else try { CallGate.call(this, p.optString("number"), store.callMethod) } catch (e: Exception) { toast(getString(R.string.call_failed)) }
            }.setNegativeButton("Cancel", null).show()
    }

    // ================================================================ waiting page (no company number yet)

    private fun buildWaitingPage(): View {
        val c = this
        val lines = listOf(
            "Your number is on its way. It stopped for tea.",
            "I called the number shop. They put me on hold.",
            "Ten digits ordered, three arrived. The 7 is always late.",
            "Shouting across the office still works. Ask anyone.",
            "I asked for a fancy number. IT said \"we'll see\".",
            "Practice time: \"Hello, Kondaas!\" Very good. Once more.",
            "I'm not sleeping. I'm on standby.",
            "My phone has not rung all night. I checked twice.",
            "If the moon rings, it's for me.",
            "Chat is already open. No number needed, no paws needed.",
        )
        val taps = listOf("Meow. Still no number.", "That tickles. Still no number.", "Jumping doesn't bring it faster. I tried.", "OK, one more jump.", "I'm a cat, not a call centre.", "You're good at this. Consider chat.")
        val sky = WinterView(c, cat = true)
        val bubble = Ui.text(c, lines[0], 16f, 0xFF16213F.toInt()).apply {
            gravity = Gravity.CENTER; background = Ui.rounded(0xFFF7FBFF.toInt(), Ui.dp(c, 20).toFloat()); setPadding(Ui.dp(c, 18), Ui.dp(c, 13), Ui.dp(c, 18), Ui.dp(c, 13)); minHeight = Ui.dp(c, 50)
        }
        var i = 0; var n = 0
        fun say(s: String) { bubble.animate().cancel(); bubble.text = s; bubble.scaleX = .9f; bubble.scaleY = .9f; bubble.animate().scaleX(1f).scaleY(1f).setDuration(260).setInterpolator(android.view.animation.OvershootInterpolator()).start() }
        val turn = object : Runnable { override fun run() { if (bubble.isShown) { i = (i + 1) % lines.size; say(lines[i]) }; bubble.postDelayed(this, 6000) } }
        bubble.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(v: View) { bubble.postDelayed(turn, 6000) }
            override fun onViewDetachedFromWindow(v: View) { bubble.removeCallbacks(turn) }
        })
        sky.setOnClickListener { it.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY); sky.hop(); say(taps[n++ % taps.size]); bubble.removeCallbacks(turn); bubble.postDelayed(turn, 6000) }
        sky.contentDescription = "A cat in a winter hat waiting for a phone call. Tap to make it jump."
        val top = Ui.vbox(c).apply { setPadding(Ui.dp(c, 24), Ui.dp(c, 24), Ui.dp(c, 24), 0) }
        top.addView(Ui.text(c, "Your company number\nis on its way", 25f, Color.WHITE, true))
        top.addView(Ui.text(c, "Kondaas is getting more numbers. When IT gives you one, this page becomes your dial pad by itself.", 14.5f, 0xE6E4ECFF.toInt()).apply { setPadding(0, Ui.dp(c, 8), 0, Ui.dp(c, 14)); setLineSpacing(0f, 1.12f) })
        top.addView(Ui.text(c, "Open chat", 15f, 0xFF04261C.toInt(), true).apply {
            gravity = Gravity.CENTER; background = Ui.pressable(0xFF7EF0C8.toInt(), Ui.dp(c, 24).toFloat(), 0x33000000); setPadding(Ui.dp(c, 26), Ui.dp(c, 13), Ui.dp(c, 26), Ui.dp(c, 13)); setOnClickListener { show(TAB_CHAT) }
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        val page = FrameLayout(c)
        page.addView(sky); page.addView(top)
        page.addView(bubble, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply { leftMargin = Ui.dp(c, 28); rightMargin = leftMargin })
        // The bubble sits just above the cat's hat, whatever the screen height.
        page.addOnLayoutChangeListener { _, _, t, _, b, _, ot, _, ob -> if (b - t != ob - ot) bubble.post { bubble.translationY = -((b - t) * .10f + Ui.dp(c, 182)) } }
        return page
    }

    /** The number arrived or was taken away: build the right page. */
    private fun numberCheck() {
        if (store.hasNumber == ready || isFinishing) return
        val good = store.hasNumber
        setContentView(buildScreen()); show(TAB_DIAL); refreshHeader(); refreshLists(); badge()
        if (good) toast("🎉 Your company number is here: ${pretty(store.user.optString("vonage_number"))}")
    }

    // ================================================================ dial tab

    private fun buildDialTab(): View {
        val c = this
        val box = Ui.vbox(c).apply { gravity = Gravity.CENTER_HORIZONTAL; setPadding(Ui.dp(c, 16), Ui.dp(c, 16), Ui.dp(c, 16), Ui.dp(c, 12)) }

        // Editable number: tap anywhere in it to move the cursor, then type or delete there.
        numberField = EditText(c).apply {
            showSoftInputOnFocus = false
            inputType = InputType.TYPE_CLASS_PHONE
            isCursorVisible = true
            background = null
            gravity = Gravity.CENTER
            textSize = 32f
            letterSpacing = 0.04f
            setTextColor(Pal.ink)
            setHintTextColor(Pal.muted)
            hint = "Enter number"
            setSingleLine()
            addTextChangedListener(object : TextWatcher {
                override fun afterTextChanged(s: Editable?) = updateMatch()
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, d: Int) {}
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, d: Int) {}
            })
        }
        box.addView(numberField, Ui.lp())
        val under = Ui.hbox(c).apply { gravity = Gravity.CENTER; minimumHeight = Ui.dp(c, 30) }
        matchView = Ui.text(c, "", 14f, Pal.muted).apply { gravity = Gravity.CENTER }
        under.addView(matchView)
        saveChip = Ui.text(c, "+ Save contact", 13f, Pal.primary, true).apply {
            setPadding(Ui.dp(c, 12), Ui.dp(c, 5), Ui.dp(c, 12), Ui.dp(c, 5))
            background = Ui.rounded((Pal.primary and 0x00FFFFFF) or 0x1A000000, Ui.dp(c, 14).toFloat())
            visibility = View.GONE
            setOnClickListener { editContact(number(), store.customerName(number()) ?: "") }
        }
        under.addView(saveChip, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = Ui.dp(c, 8) })
        box.addView(under, Ui.lp())

        val keys = listOf("1" to "", "2" to "ABC", "3" to "DEF", "4" to "GHI", "5" to "JKL", "6" to "MNO",
            "7" to "PQRS", "8" to "TUV", "9" to "WXYZ", "*" to "", "0" to "+", "#" to "")
        val grid = Ui.vbox(c).apply { setPadding(0, Ui.dp(c, 8), 0, 0) }
        for (row in keys.chunked(3)) {
            val r = Ui.hbox(c).apply { gravity = Gravity.CENTER }
            for ((d, letters) in row) r.addView(key(d, letters))
            grid.addView(r)
        }
        box.addView(grid)

        val actions = Ui.hbox(c).apply { gravity = Gravity.CENTER; setPadding(0, Ui.dp(c, 10), 0, 0) }
        actions.addView(View(c), LinearLayout.LayoutParams(Ui.dp(c, 76), 1))
        val callBtn = FrameLayout(c).apply {
            background = Ui.pressable(Pal.call, Ui.dp(c, 36).toFloat(), 0x44FFFFFF)
            elevation = Ui.dp(c, 4).toFloat()
            addView(Ui.icon(c, R.drawable.ic_call, Color.WHITE, 30).apply { layoutParams = FrameLayout.LayoutParams(Ui.dp(c, 30), Ui.dp(c, 30), Gravity.CENTER) })
            setOnClickListener {
                it.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                if (number().isEmpty()) {
                    // Like a phone: an empty dial pad recalls the last number.
                    val last = store.recent.optJSONObject(0)?.optString("customer").orEmpty()
                    if (last.isNotEmpty()) setNumber(last)
                } else startCall(number())
            }
        }
        actions.addView(callBtn, LinearLayout.LayoutParams(Ui.dp(c, 72), Ui.dp(c, 72)).apply { marginStart = Ui.dp(c, 18); marginEnd = Ui.dp(c, 18) })
        actions.addView(Ui.icon(c, R.drawable.ic_backspace, Pal.muted, 28).apply {
            setPadding(Ui.dp(c, 22), Ui.dp(c, 22), Ui.dp(c, 22), Ui.dp(c, 22))
            layoutParams = LinearLayout.LayoutParams(Ui.dp(c, 76), Ui.dp(c, 72))
            setOnClickListener { backspace() }
            setOnLongClickListener { numberField.setText(""); true }
        })
        box.addView(actions)
        return android.widget.ScrollView(c).apply { addView(box); isFillViewport = true }
    }

    private fun key(d: String, letters: String): View {
        val c = this
        return Ui.vbox(c).apply {
            gravity = Gravity.CENTER
            background = Ui.pressable(Pal.keyBg, Ui.dp(c, 36).toFloat())
            elevation = Ui.dp(c, 1).toFloat()
            addView(Ui.text(c, d, 28f, Pal.ink).apply { gravity = Gravity.CENTER })
            if (letters.isNotEmpty()) addView(Ui.text(c, letters, 10f, Pal.muted).apply { gravity = Gravity.CENTER; letterSpacing = 0.15f })
            setOnClickListener { it.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY); insert(d) }
            if (d == "0") setOnLongClickListener { insert("+"); true }
            layoutParams = LinearLayout.LayoutParams(Ui.dp(c, 72), Ui.dp(c, 72)).apply { setMargins(Ui.dp(c, 14), Ui.dp(c, 6), Ui.dp(c, 14), Ui.dp(c, 6)) }
        }
    }

    /** Types at the cursor (or replaces the selected digits), like a phone dialer. */
    private fun insert(s: String) {
        val e = numberField.text
        if (e.length >= 16) return
        var a = numberField.selectionStart
        var b = numberField.selectionEnd
        if (!numberField.hasFocus() || a < 0) { a = e.length; b = e.length }
        val start = minOf(a, b); val end = maxOf(a, b)
        e.replace(start, end, s)
        numberField.setSelection((start + s.length).coerceAtMost(numberField.text.length))
    }

    /** Deletes the digit before the cursor (or the selected digits). */
    private fun backspace() {
        val e = numberField.text
        if (e.isEmpty()) return
        var a = numberField.selectionStart
        var b = numberField.selectionEnd
        if (!numberField.hasFocus() || a < 0) { a = e.length; b = e.length }
        val start = minOf(a, b); val end = maxOf(a, b)
        if (start != end) { e.delete(start, end); numberField.setSelection(start) }
        else if (start > 0) { e.delete(start - 1, start); numberField.setSelection(start - 1) }
    }

    private fun number() = numberField.text.toString().filter { it.isDigit() || it == '+' }

    private fun setNumber(n: String) {
        numberField.setText(n.filter { it.isDigit() || it == '+' }.take(16))
        numberField.setSelection(numberField.text.length)
    }

    private fun updateMatch() {
        if (!::saveChip.isInitialized) return
        val n = number()
        val name = if (n.length >= 10) store.customerName(n) else null
        matchView.text = name ?: ""
        matchView.setTextColor(Pal.primary)
        saveChip.visibility = if (n.length >= 10) View.VISIBLE else View.GONE
        saveChip.text = if (name != null) "Edit" else "+ Save contact"
    }

    // ================================================================ contacts tab

    private fun buildCustomersTab(): View {
        val c = this
        val box = Ui.vbox(c).apply { setPadding(Ui.dp(c, 14), Ui.dp(c, 12), Ui.dp(c, 14), 0) }
        val top = Ui.hbox(c)
        customerSearch = EditText(c).apply {
            hint = "Search name or number"
            setSingleLine()
            setTextColor(Pal.ink); setHintTextColor(Pal.muted)
            background = Ui.rounded(Pal.card, Ui.dp(c, 24).toFloat(), Pal.line, Ui.dp(c, 1))
            setPadding(Ui.dp(c, 18), Ui.dp(c, 12), Ui.dp(c, 18), Ui.dp(c, 12))
            addTextChangedListener(object : TextWatcher {
                override fun afterTextChanged(s: Editable?) = filterCustomers()
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, d: Int) {}
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, d: Int) {}
            })
        }
        top.addView(customerSearch, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        top.addView(Ui.text(c, "+ New", 14f, Color.WHITE, true).apply {
            setPadding(Ui.dp(c, 16), Ui.dp(c, 12), Ui.dp(c, 16), Ui.dp(c, 12))
            background = Ui.pressable(Pal.primary, Ui.dp(c, 24).toFloat(), 0x44FFFFFF)
            setOnClickListener { editContact("", "") }
        }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = Ui.dp(c, 8) })
        box.addView(top, Ui.lp())
        box.addView(Ui.text(c, "Shared with everyone in the office. Long-press a contact to edit.", 12f, Pal.muted).apply { setPadding(Ui.dp(c, 6), Ui.dp(c, 6), 0, 0) })
        customersList = ListView(c).apply { divider = null; setPadding(0, Ui.dp(c, 6), 0, Ui.dp(c, 8)); clipToPadding = false }
        box.addView(customersList, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        return box
    }

    private fun filterCustomers() {
        if (!::customersList.isInitialized) return
        val ql = customerSearch.text.toString().trim().lowercase()
        val qd = ql.filter { it.isDigit() }
        val out = mutableListOf<Pair<String, String>>()
        val cs = store.customers
        for (i in 0 until cs.length()) {
            val o = cs.getJSONObject(i)
            val name = o.optString("name")
            val phone = o.optString("phone")
            if (ql.isEmpty() || name.lowercase().contains(ql) || (qd.length >= 3 && phone.contains(qd))) out += name to phone
            if (out.size >= 500) break
        }
        customersList.adapter = rowsAdapter(out.size, empty = if (cs.length() == 0) "No contacts yet. Tap + New, or save a number from the dial pad." else "Nothing matches.") { i, row ->
            val (name, phone) = out[i]
            personRow(row, name.ifEmpty { phone }, pretty(phone), null) { startCall(phone, name) }
            row.setOnLongClickListener { editContact(phone, name); true }
        }
    }

    /** Add or edit a shared contact; saved on the office switch so every phone sees it. */
    private fun editContact(phone: String, name: String) {
        val c = this
        val form = Ui.vbox(c).apply { setPadding(Ui.dp(c, 22), Ui.dp(c, 8), Ui.dp(c, 22), 0) }
        val nameField = EditText(c).apply { hint = "Name"; setText(name); setSingleLine(); inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_WORDS }
        val phoneField = EditText(c).apply { hint = "Phone number"; setText(phone); setSingleLine(); inputType = InputType.TYPE_CLASS_PHONE }
        form.addView(nameField); form.addView(phoneField)
        val b = AlertDialog.Builder(c).setTitle(if (name.isEmpty()) "Save contact" else "Edit contact").setView(form)
            .setPositiveButton("Save", null).setNegativeButton("Cancel", null)
        if (name.isNotEmpty()) b.setNeutralButton("Delete") { _, _ ->
            AlertDialog.Builder(c).setMessage("Delete $name for everyone?").setPositiveButton("Delete") { _, _ ->
                thread {
                    try {
                        val r = Api(store).deleteContact(phone)
                        r.optJSONArray("customers")?.let { store.customers = it }
                        runOnUiThread { toast("Deleted"); refreshLists(); updateMatch() }
                    } catch (e: Exception) { runOnUiThread { toast("Couldn't delete: ${e.message}") } }
                }
            }.setNegativeButton("Cancel", null).show()
        }
        val dlg = b.show()
        dlg.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener { btn ->
            val n = nameField.text.toString().trim()
            val p = phoneField.text.toString().filter { it.isDigit() || it == '+' }
            if (n.isEmpty()) { nameField.error = "Enter a name"; return@setOnClickListener }
            if (!Phone.valid(p)) { phoneField.error = "Not a valid number"; return@setOnClickListener }
            btn.isEnabled = false
            thread {
                try {
                    val r = Api(store).saveContact(p, n, phone.takeIf { o -> o.isNotEmpty() && o != p })
                    r.optJSONArray("customers")?.let { store.customers = it }
                    runOnUiThread { dlg.dismiss(); toast("Saved: $n"); refreshLists(); updateMatch() }
                } catch (e: Exception) {
                    runOnUiThread { btn.isEnabled = true; toast("Couldn't save: ${e.message ?: e.javaClass.simpleName}") }
                }
            }
        }
    }

    // ================================================================ recent tab

    private fun buildRecentTab(): View {
        recentList = ListView(this).apply { divider = null; setPadding(Ui.dp(context, 14), Ui.dp(context, 10), Ui.dp(context, 14), Ui.dp(context, 10)); clipToPadding = false }
        return recentList
    }

    private fun refreshLists() {
        if (!::recentList.isInitialized) return
        val r = store.recent
        recentList.adapter = rowsAdapter(r.length(), empty = "No calls yet.") { i, row ->
            val o = r.getJSONObject(i)
            val inbound = o.optString("direction") == "inbound"
            val num = o.optString("customer")
            val who = store.customerName(num) ?: o.optString("name").ifEmpty { pretty(num) }
            personRow(row, who, (if (who == pretty(num)) "" else pretty(num) + " · ") + (if (inbound) "Incoming · " else "Outgoing · ") + ago(o.optString("startedAt")), if (inbound) R.drawable.ic_in else R.drawable.ic_out) {
                startCall(num, who)
            }
            row.setOnLongClickListener { editContact(num, store.customerName(num) ?: ""); true }
        }
        filterCustomers()
    }

    // ================================================================ recordings tab

    private fun buildRecordingsTab(): View {
        val c = this
        val box = Ui.vbox(c).apply { setPadding(Ui.dp(c, 14), Ui.dp(c, 10), Ui.dp(c, 14), 0) }
        val top = Ui.hbox(c)
        top.addView(Ui.text(c, "Your recorded calls", 15f, Pal.ink, true), Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        recordingsProgress = ProgressBar(c).apply { visibility = View.GONE; layoutParams = LinearLayout.LayoutParams(Ui.dp(c, 22), Ui.dp(c, 22)) }
        top.addView(recordingsProgress)
        top.addView(Ui.text(c, "Refresh", 14f, Pal.primary, true).apply {
            setPadding(Ui.dp(c, 12), Ui.dp(c, 8), Ui.dp(c, 4), Ui.dp(c, 8))
            setOnClickListener { loadRecordings() }
        })
        box.addView(top)
        recordingsState = Ui.text(c, "", 13f, Pal.muted)
        box.addView(recordingsState)
        recordingsList = ListView(c).apply { divider = null; setPadding(0, Ui.dp(c, 6), 0, Ui.dp(c, 8)); clipToPadding = false }
        box.addView(recordingsList, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        return box
    }

    private fun loadRecordings() {
        recordingsProgress.visibility = View.VISIBLE
        recordingsState.text = "Loading…"
        thread {
            try {
                val list = Api(store).recordings().optJSONArray("recordings") ?: JSONArray()
                runOnUiThread {
                    recordings = list
                    recordingsState.text = if (list.length() == 0) "No recordings yet. They appear a few minutes after a call." else "${list.length()} recordings · ▶ play · ⬇ save"
                    drawRecordings()
                }
            } catch (e: Exception) {
                runOnUiThread { recordingsState.text = "Couldn't load recordings: ${e.message ?: e.javaClass.simpleName}" }
            } finally {
                runOnUiThread { recordingsProgress.visibility = View.GONE }
            }
        }
    }

    private fun drawRecordings() {
        recordingsList.adapter = rowsAdapter(recordings.length(), empty = "") { i, row ->
            val o = recordings.getJSONObject(i)
            val id = o.optString("id")
            val inbound = o.optString("direction").equals("INBOUND", true)
            val other = if (inbound) o.optString("caller") else o.optString("dialled")
            val who = store.customerName(other) ?: o.optString("customer_name").takeIf { it.isNotBlank() && it != "null" } ?: pretty(other)
            val secs = o.optInt("duration_s", 0)
            personRow(row, who, "${when_(o.optString("started_at"))} · ${secs / 60}:${String.format("%02d", secs % 60)}", if (inbound) R.drawable.ic_in else R.drawable.ic_out, null)
            val actions = Ui.hbox(this)
            actions.addView(roundButton(if (playingId == id) R.drawable.ic_pause else R.drawable.ic_play, Pal.primary) { togglePlay(id) })
            actions.addView(roundButton(R.drawable.ic_download, Pal.muted) { saveRecording(id, who) })
            row.addView(actions)
        }
    }

    private fun roundButton(icon: Int, tint: Int, onClick: () -> Unit) = ImageView(this).apply {
        setImageResource(icon)
        imageTintList = ColorStateList.valueOf(tint)
        background = Ui.pressable((tint and 0x00FFFFFF) or 0x1A000000, Ui.dp(context, 20).toFloat())
        setPadding(Ui.dp(context, 9), Ui.dp(context, 9), Ui.dp(context, 9), Ui.dp(context, 9))
        layoutParams = LinearLayout.LayoutParams(Ui.dp(context, 40), Ui.dp(context, 40)).apply { marginStart = Ui.dp(context, 6) }
        setOnClickListener { onClick() }
    }

    private fun fetchRecording(id: String): File {
        val f = File(cacheDir, "rec-$id.mp3")
        if (!f.exists() || f.length() == 0L) Api(store).download("/api/app/recordings/$id/audio", f)
        return f
    }

    private fun togglePlay(id: String) {
        if (playingId == id) { player?.release(); player = null; playingId = null; drawRecordings(); return }
        player?.release(); player = null
        playingId = id
        drawRecordings()
        thread {
            try {
                val f = fetchRecording(id)
                runOnUiThread {
                    if (playingId != id) return@runOnUiThread
                    player = MediaPlayer().apply {
                        setDataSource(f.absolutePath)
                        setOnCompletionListener { playingId = null; drawRecordings() }
                        prepare(); start()
                    }
                }
            } catch (e: Exception) {
                runOnUiThread { playingId = null; drawRecordings(); toast("Couldn't play: ${e.message ?: e.javaClass.simpleName}") }
            }
        }
    }

    private fun saveRecording(id: String, who: String) {
        toast("Saving…")
        thread {
            try {
                val where = Recordings.saveToDownloads(this, fetchRecording(id), "Kondaas-${who.filter { it.isLetterOrDigit() }.take(20)}-$id.mp3")
                runOnUiThread { toast("Saved to $where") }
            } catch (e: Exception) {
                runOnUiThread { toast("Couldn't save: ${e.message ?: e.javaClass.simpleName}") }
            }
        }
    }

    // ================================================================ rows

    private fun rowsAdapter(count: Int, empty: String, bind: (Int, LinearLayout) -> Unit) = object : BaseAdapter() {
        override fun getCount() = if (count == 0 && empty.isNotEmpty()) 1 else count
        override fun getItem(p: Int) = p
        override fun getItemId(p: Int) = p.toLong()
        override fun getView(p: Int, convertView: View?, parent: ViewGroup): View {
            val ctx = this@MainActivity
            if (count == 0) return Ui.text(ctx, empty, 14f, Pal.muted).apply { gravity = Gravity.CENTER; setPadding(Ui.dp(ctx, 20), Ui.dp(ctx, 48), Ui.dp(ctx, 20), 0) }
            val row = Ui.hbox(ctx).apply {
                background = Ui.pressable(Pal.card, Ui.dp(ctx, 14).toFloat())
                setPadding(Ui.dp(ctx, 12), Ui.dp(ctx, 10), Ui.dp(ctx, 10), Ui.dp(ctx, 10))
            }
            val wrap = FrameLayout(ctx).apply { setPadding(0, Ui.dp(ctx, 4), 0, Ui.dp(ctx, 4)); addView(row) }
            bind(p, row)
            if (convertView == null && p < 12) Ui.fadeIn(wrap, p * 25L)
            return wrap
        }
    }

    private fun personRow(row: LinearLayout, title: String, sub: String, dirIcon: Int?, onCall: (() -> Unit)?) {
        val c = this
        row.addView(Ui.avatar(c, title))
        val texts = Ui.vbox(c).apply { setPadding(Ui.dp(c, 12), 0, Ui.dp(c, 8), 0) }
        texts.addView(Ui.text(c, title, 15f, Pal.ink, true).apply { maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END })
        if (sub.isNotEmpty() || dirIcon != null) {
            val line = Ui.hbox(c)
            if (dirIcon != null) line.addView(Ui.icon(c, dirIcon, if (dirIcon == R.drawable.ic_in) Pal.primary else Pal.accent, 14))
            line.addView(Ui.text(c, " $sub", 12f, Pal.muted))
            texts.addView(line)
        }
        row.addView(texts, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        if (onCall != null) {
            row.addView(roundButton(R.drawable.ic_call, Pal.call) { onCall() })
            row.setOnClickListener { onCall() }
        }
    }

    // ================================================================ calling
    //
    // Same calling method as v2.2 (which worked on every phone): ask the switch, then start
    // ACTION_CALL straight from this screen. Only the look changed: a panel shows the steps.

    private fun startCall(number: String, name: String? = null, colleague: Int = 0) {
        if (callInProgress) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CALL_PHONE) != PackageManager.PERMISSION_GRANTED) {
            askPermissions(); toast(getString(R.string.need_call_permission)); return
        }
        if (colleague == 0 && !Phone.valid(number)) { toast("That doesn't look like a phone number"); return }
        if (!CallGate.canCallDirectly(this)) { callingBlocked(); return }
        val customer = Phone.clean(number)
        val who = name?.takeIf { it.isNotBlank() } ?: store.customerName(customer) ?: ""
        callInProgress = true
        panelShow(customer, who)
        thread {
            try {
                val r = if (colleague != 0) Api(store).callColleague(colleague) else Api(store).callback(customer)
                if (colleague == 0) store.addCall(JSONObject().put("customer", customer).put("direction", "outbound").put("method", "tap")
                    .put("startedAt", Instant.now().toString()).put("name", who))
                if (r.optString("mode") == "dialin") {
                    val dial = r.optString("dial")
                    runOnUiThread { panelStep(1) }
                    // v2.2 way (ACTION_CALL), office number in +91 form.
                    CallGate.call(this, dial, store.callMethod)
                    dialledAt = System.currentTimeMillis()
                    runOnUiThread { panelStep(2) }
                } else runOnUiThread { panelStep(1, "The office will ring your phone in a few seconds. Answer it.") }
            } catch (e: Exception) {
                runOnUiThread {
                    panelFail(when (e) {
                        is ApiException -> e.message ?: "The office switch refused the call"
                        is SecurityException -> "Allow the Phone permission for Kondaas Dialer, then try again."
                        else -> "Couldn't reach the company switch. Check this phone's internet and try again.\n(${e.javaClass.simpleName})"
                    })
                }
            } finally {
                callInProgress = false
            }
        }
        if (colleague == 0) numberField.setText("")
    }

    private var stepDots = listOf<TextView>()
    private var stepTexts = listOf<TextView>()
    private lateinit var panelMsg: TextView
    private lateinit var panelBtn: TextView

    private fun panelShow(customer: String, who: String) {
        val c = this
        callPanel.removeAllViews()
        val company = store.user.optString("vonage_number").takeIf { it.isNotBlank() && it != "null" }?.let { pretty(it) } ?: "the company number"
        val card = Ui.vbox(c).apply {
            background = Ui.rounded(Pal.primaryDark, Ui.dp(c, 22).toFloat())
            setPadding(Ui.dp(c, 22), Ui.dp(c, 22), Ui.dp(c, 22), Ui.dp(c, 18))
            gravity = Gravity.CENTER_HORIZONTAL
        }
        card.addView(Ui.avatar(c, who.ifEmpty { customer }, 72).apply { textSize = 28f })
        card.addView(Ui.text(c, who.ifEmpty { pretty(customer) }, 22f, Color.WHITE, true).apply { gravity = Gravity.CENTER; setPadding(0, Ui.dp(c, 10), 0, 0) })
        val mate = customer.isEmpty() // a colleague: their number stays private
        if (who.isNotEmpty() && !mate) card.addView(Ui.text(c, pretty(customer), 14f, 0xCCFFFFFF.toInt()).apply { gravity = Gravity.CENTER })
        card.addView(Ui.text(c, if (mate) "They see $company" else "Customer will see $company", 13f, Pal.accent).apply { gravity = Gravity.CENTER; setPadding(0, Ui.dp(c, 4), 0, Ui.dp(c, 14)) })
        val dots = mutableListOf<TextView>(); val texts = mutableListOf<TextView>()
        for (label in listOf("Asking the office switch", "Calling the office line", if (mate) "Connecting you to $who" else "Connecting you to the customer")) {
            val row = Ui.hbox(c).apply { setPadding(0, Ui.dp(c, 5), 0, Ui.dp(c, 5)) }
            val dot = Ui.text(c, "", 12f, Color.WHITE, true).apply { gravity = Gravity.CENTER; layoutParams = LinearLayout.LayoutParams(Ui.dp(c, 24), Ui.dp(c, 24)) }
            val t = Ui.text(c, label, 15f, 0x99FFFFFF.toInt()).apply { setPadding(Ui.dp(c, 12), 0, 0, 0) }
            row.addView(dot); row.addView(t); card.addView(row, Ui.lp())
            dots += dot; texts += t
        }
        stepDots = dots; stepTexts = texts
        panelMsg = Ui.text(c, "", 13f, 0xDDFFFFFF.toInt()).apply { gravity = Gravity.CENTER; setPadding(0, Ui.dp(c, 10), 0, Ui.dp(c, 10)) }
        card.addView(panelMsg, Ui.lp())
        panelBtn = Ui.text(c, "Hide", 15f, Color.WHITE, true).apply {
            gravity = Gravity.CENTER
            background = Ui.pressable(0x33FFFFFF, Ui.dp(c, 22).toFloat(), 0x44FFFFFF)
            setPadding(0, Ui.dp(c, 12), 0, Ui.dp(c, 12))
            setOnClickListener { panelHide() }
        }
        card.addView(panelBtn, Ui.lp())
        callPanel.addView(card, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER).apply {
            setMargins(Ui.dp(c, 22), 0, Ui.dp(c, 22), 0)
        })
        dots.indices.forEach { setDot(it, 0) }
        setDot(0, 1)
        callPanel.visibility = View.VISIBLE
        callPanel.alpha = 0f
        callPanel.animate().alpha(1f).setDuration(150).start()
        card.scaleX = 0.92f; card.scaleY = 0.92f
        card.animate().scaleX(1f).scaleY(1f).setDuration(220).start()
    }

    /** state: 0 waiting, 1 active, 2 done, 3 failed */
    private fun setDot(i: Int, state: Int) {
        val d = stepDots.getOrNull(i) ?: return
        d.text = when (state) { 2 -> "✓"; 3 -> "!"; else -> "${i + 1}" }
        d.background = Ui.circle(when (state) { 2 -> 0xFF22C55E.toInt(); 1 -> 0xFFF59E0B.toInt(); 3 -> 0xFFEF4444.toInt(); else -> 0x33FFFFFF })
        stepTexts[i].setTextColor(if (state == 0) 0x99FFFFFF.toInt() else Color.WHITE)
    }

    private fun panelStep(n: Int, msg: String? = null) {
        if (callPanel.visibility != View.VISIBLE) return
        for (i in 0 until n) setDot(i, 2)
        setDot(n, 1)
        panelMsg.text = msg ?: if (n >= 2) "The switch connects your call in a second or two." else ""
    }

    private fun panelDone() {
        if (callPanel.visibility != View.VISIBLE) return
        for (i in stepDots.indices) setDot(i, 2)
        panelMsg.text = "Call finished. It was recorded under the company number."
        panelBtn.text = "Done"
        Handler(Looper.getMainLooper()).postDelayed({ panelHide() }, 3500)
    }

    private fun panelFail(msg: String) {
        val i = stepDots.indexOfFirst { it.text != "✓" }.coerceAtLeast(0)
        setDot(i, 3)
        panelMsg.text = msg
        panelBtn.text = "Close"
    }

    private fun panelHide() {
        callPanel.animate().alpha(0f).setDuration(150).withEndAction { callPanel.visibility = View.GONE }.start()
    }

    // ================================================================ header, status, settings, theme

    private fun refreshHeader() {
        val u = store.user
        val num = u.optString("vonage_number").takeIf { it.isNotBlank() && it != "null" }
        subtitle.text = "${u.optString("name")} · ${num?.let { pretty(it) } ?: "number coming soon"} · v${BuildConfig.VERSION_NAME}"
        val s = u.optString("status", "available")
        statusChip.text = "● " + (statuses.firstOrNull { it.first == s }?.second ?: s)
        val col = when (s) { "available" -> 0xFF22C55E.toInt(); "busy" -> 0xFFF59E0B.toInt(); "offline" -> 0xFFEF4444.toInt(); else -> 0xFF94A3B8.toInt() }
        statusChip.background = Ui.rounded(0x33FFFFFF, Ui.dp(this, 14).toFloat(), col, Ui.dp(this, 1))
    }

    private fun pickStatus() {
        AlertDialog.Builder(this).setTitle("Your status").setItems(statuses.map { it.second }.toTypedArray()) { _, i ->
            val s = statuses[i].first
            thread {
                try {
                    Api(store).setStatus(s)
                    store.user = store.user.put("status", s)
                    runOnUiThread { refreshHeader() }
                } catch (e: Exception) { runOnUiThread { toast(getString(R.string.status_offline)) } }
            }
        }.show()
    }

    private fun pickTheme() {
        val names = Pal.THEMES.map { it.label }.toTypedArray()
        val cur = Pal.THEMES.indexOfFirst { it.key == store.theme }.coerceAtLeast(0)
        AlertDialog.Builder(this).setTitle("Theme").setSingleChoiceItems(names, cur) { d, i ->
            store.theme = Pal.THEMES[i].key
            d.dismiss()
            recreate()
        }.show()
    }

    private fun pickSize() {
        val sizes = listOf(.88f to "Small", 1f to "Normal", 1.15f to "Large", 1.3f to "Extra large")
        AlertDialog.Builder(this).setTitle("Text and button size").setSingleChoiceItems(sizes.map { it.second }.toTypedArray(), sizes.indexOfFirst { it.first == store.size }) { d, i -> d.dismiss(); store.size = sizes[i].first; recreate() }.show()
    }

    private fun settingsMenu() {
        val items = arrayOf("Theme", "Refresh", "Call test", "Connection check", "App network settings", "Sign out", if (store.instant) "Turn off instant messages" else "Turn on instant messages", "Your status", "Text and button size", "Show the customer on incoming calls")
        AlertDialog.Builder(this).setTitle("Settings").setItems(items) { _, which ->
            when (which) {
                0 -> pickTheme()
                1 -> onResume()
                2 -> callTest()
                3 -> connectionCheck(this, store.server)
                6 -> { store.instant = !store.instant; if (store.instant) ChatHub.startService(this) else stopService(Intent(this, ChatService::class.java)); toast(if (store.instant) "Messages arrive at once" else "Messages may arrive 15 minutes late while the app is closed") }
                7 -> editAbout()
                8 -> pickSize()
                9 -> askCard(force = true)
                4 -> openAppSettings(this)
                5 -> AlertDialog.Builder(this).setMessage(R.string.sign_out_confirm)
                    .setPositiveButton("Sign out") { _, _ -> signOut() }.setNegativeButton("Cancel", null).show()
            }
        }.show()
    }

    /** Android would open the dialer instead of calling: explain and open the right settings page. */
    private fun callingBlocked() {
        AlertDialog.Builder(this).setTitle("Calls are blocked for this app")
            .setMessage("Android will only open the dialer, not place the call.\n\n" + CallGate.report(this) +
                "\nFix: App settings → Permissions → Phone → Allow. On Samsung also check \"Make and manage phone calls\".")
            .setPositiveButton("Open app settings") { _, _ -> openAppSettings(this) }
            .setNeutralButton("Ask again") { _, _ -> requestPermissions(arrayOf(Manifest.permission.CALL_PHONE), 2) }
            .setNegativeButton("Close", null).show()
    }

    /** Lets staff check, on their own phone, which way of placing a call goes straight through. */
    private fun callTest() {
        val dial = store.user.optString("vonage_number").takeIf { it.isNotBlank() && it != "null" } ?: ""
        AlertDialog.Builder(this).setTitle("Call test")
            .setMessage(CallGate.report(this) + "\nMethod in use: ${if (store.callMethod == 2) "2 (placeCall)" else "1 (ACTION_CALL, as v2.2)"}" +
                "\n\nTest calls dial your office line ${pretty(dial)} directly (no customer). If the phone opens its dialer instead of calling, that method is blocked.")
            .setPositiveButton("Test method 1") { _, _ -> testCall(dial, 1) }
            .setNeutralButton("Test method 2") { _, _ -> testCall(dial, 2) }
            .setNegativeButton("App settings") { _, _ -> openAppSettings(this) }.show()
    }

    private fun testCall(dial: String, method: Int) {
        if (dial.isEmpty()) { toast("No office number on your account"); return }
        try {
            store.callMethod = method
            CallGate.call(this, dial, method)
            toast("Method $method will be used from now on")
        } catch (e: Exception) { toast("Method $method failed: ${e.javaClass.simpleName}: ${e.message}") }
    }

    private fun askPermissions() {
        val wanted = mutableListOf(Manifest.permission.CALL_PHONE, Manifest.permission.READ_PHONE_STATE, Manifest.permission.READ_CALL_LOG)
        if (Build.VERSION.SDK_INT >= 33) wanted += Manifest.permission.POST_NOTIFICATIONS
        val missing = wanted.filter { ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty()) requestPermissions(missing.toTypedArray(), 1)
    }

    private fun toast(s: String) = Toast.makeText(this, s, Toast.LENGTH_LONG).show()

    private fun signOut() {
        stopService(Intent(this, ChatService::class.java))
        store.signOut()
        startActivity(Intent(this, LoginActivity::class.java))
        finish()
    }

    companion object {
        const val TAB_DIAL = 1
        const val TAB_CUSTOMERS = 2
        const val TAB_RECENT = 3
        const val TAB_RECORDINGS = 4
        const val TAB_CHAT = 5

        /** 919876543210 / +919876543210 -> +91 98765 43210 for reading. */
        fun pretty(n: String): String {
            val d = n.filter { it.isDigit() }
            return when {
                d.length == 12 && d.startsWith("91") -> "+91 ${d.substring(2, 7)} ${d.substring(7)}"
                d.length == 10 -> "${d.substring(0, 5)} ${d.substring(5)}"
                d.length == 11 && d.startsWith("0") -> "0${d.substring(1, 6)} ${d.substring(6)}"
                else -> n
            }
        }

        fun ago(iso: String): String = try {
            val m = (System.currentTimeMillis() - Instant.parse(iso).toEpochMilli()) / 60000
            when { m < 1 -> "just now"; m < 60 -> "$m min ago"; m < 1440 -> "${m / 60} h ago"; else -> "${m / 1440} d ago" }
        } catch (_: Exception) { "" }

        fun when_(iso: String): String = try {
            val t = if (iso.endsWith("Z") || iso.contains("+")) Instant.parse(iso.replace(Regex("\\+0000$"), "Z")) else Instant.parse(iso + "Z")
            DateTimeFormatter.ofPattern("d MMM, h:mm a").withZone(ZoneId.systemDefault()).format(t)
        } catch (_: Exception) { iso.take(16).replace('T', ' ') }
    }
}

/** Shows which network the phone uses and whether the switch answers. */
fun connectionCheck(a: android.app.Activity, server: String) {
    val dlg = AlertDialog.Builder(a).setTitle("Connection check").setMessage("Checking…").setPositiveButton("OK", null).show()
    thread {
        val text = Net.check(a, server)
        a.runOnUiThread { dlg.setMessage(text) }
    }
}

/** Opens this app's system settings page (where OPPO/ColorOS keeps per-app Wi-Fi and data switches). */
fun openAppSettings(a: android.app.Activity) {
    a.startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:" + a.packageName)))
}
