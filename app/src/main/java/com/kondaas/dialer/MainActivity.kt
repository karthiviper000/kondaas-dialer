package com.kondaas.dialer

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.MediaPlayer
import android.os.Build
import android.os.Bundle
import android.text.Editable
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
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.android.material.bottomnavigation.BottomNavigationView
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.concurrent.thread

class MainActivity : AppCompatActivity() {

    private lateinit var store: Store
    private lateinit var content: FrameLayout
    private lateinit var subtitle: TextView
    private lateinit var statusChip: TextView
    private val tabs = mutableMapOf<Int, View>()
    private var current = TAB_DIAL

    // Dial tab
    private val digits = StringBuilder()
    private lateinit var numberView: TextView
    private lateinit var matchView: TextView

    // Customers / recent / recordings
    private lateinit var customersList: ListView
    private lateinit var recentList: ListView
    private lateinit var recordingsList: ListView
    private lateinit var recordingsState: TextView
    private lateinit var recordingsProgress: ProgressBar
    private var recordings = JSONArray()
    private var player: MediaPlayer? = null
    private var playingId: String? = null

    private val statuses = listOf("available" to "Available", "busy" to "Busy", "on_leave" to "On leave", "offline" to "Offline")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(this)
        if (!store.signedIn) {
            startActivity(Intent(this, LoginActivity::class.java))
            finish()
            return
        }
        setContentView(buildScreen())
        show(savedInstanceState?.getInt("tab") ?: TAB_DIAL)
        askPermissions()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt("tab", current)
    }

    override fun onResume() {
        super.onResume()
        if (!::store.isInitialized || !store.signedIn) return
        refreshHeader()
        refreshLists()
        thread {
            try {
                val b = Api(store).bootstrap()
                store.saveSession(b.put("token", store.token))
                Api(store).flushLog()
                runOnUiThread { refreshHeader(); refreshLists() }
            } catch (e: ApiException) {
                if (e.status == 401) runOnUiThread { signOut() }
            } catch (_: Exception) { /* switch not reachable right now; cached data stays */ }
        }
    }

    override fun onDestroy() {
        player?.release()
        super.onDestroy()
    }

    // ---------------------------------------------------------------- layout

    private fun buildScreen(): View {
        val c = this
        val root = Ui.vbox(c).apply { setBackgroundColor(Ui.color(c, R.color.k_bg)) }

        // Header
        val header = Ui.hbox(c).apply {
            setBackgroundColor(Ui.color(c, R.color.k_primary))
            setPadding(Ui.dp(c, 20), Ui.dp(c, 18), Ui.dp(c, 8), Ui.dp(c, 16))
        }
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
        val more = Ui.icon(c, R.drawable.ic_more, Color.WHITE).apply {
            setPadding(Ui.dp(c, 10), Ui.dp(c, 10), Ui.dp(c, 10), Ui.dp(c, 10))
            layoutParams = LinearLayout.LayoutParams(Ui.dp(c, 44), Ui.dp(c, 44))
            setOnClickListener { settingsMenu() }
        }
        header.addView(more)
        root.addView(header)

        content = FrameLayout(c)
        root.addView(content, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        tabs[TAB_DIAL] = buildDialTab()
        tabs[TAB_CUSTOMERS] = buildCustomersTab()
        tabs[TAB_RECENT] = buildRecentTab()
        tabs[TAB_RECORDINGS] = buildRecordingsTab()
        tabs.values.forEach { it.visibility = View.GONE; content.addView(it) }

        val nav = BottomNavigationView(c).apply {
            setBackgroundColor(Ui.color(c, R.color.k_card))
            menu.add(0, TAB_DIAL, 0, "Dial").setIcon(R.drawable.ic_dialpad)
            menu.add(0, TAB_CUSTOMERS, 1, "Customers").setIcon(R.drawable.ic_people)
            menu.add(0, TAB_RECENT, 2, "Recent").setIcon(R.drawable.ic_history)
            menu.add(0, TAB_RECORDINGS, 3, "Recordings").setIcon(R.drawable.ic_mic)
            labelVisibilityMode = com.google.android.material.navigation.NavigationBarView.LABEL_VISIBILITY_LABELED
            itemIconTintList = android.content.res.ColorStateList(
                arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()),
                intArrayOf(Ui.color(c, R.color.k_primary), Ui.color(c, R.color.k_muted)),
            )
            itemTextColor = itemIconTintList
            setOnItemSelectedListener { show(it.itemId); true }
            elevation = Ui.dp(c, 8).toFloat()
        }
        navView = nav
        root.addView(nav)
        return root
    }

    private var navView: BottomNavigationView? = null

    private var switching = false

    private fun show(tab: Int) {
        if (switching) return
        current = tab
        tabs.forEach { (k, v) ->
            if (k == tab) {
                v.visibility = View.VISIBLE
                v.alpha = 0f
                v.animate().alpha(1f).setDuration(180).start()
            } else v.visibility = View.GONE
        }
        if (navView?.selectedItemId != tab) { switching = true; navView?.selectedItemId = tab; switching = false }
        if (tab == TAB_RECORDINGS && recordings.length() == 0) loadRecordings()
        if (tab == TAB_RECENT) refreshLists()
    }

    // ---------------------------------------------------------------- dial tab

    private fun buildDialTab(): View {
        val c = this
        val box = Ui.vbox(c).apply { gravity = Gravity.CENTER_HORIZONTAL; setPadding(0, Ui.dp(c, 18), 0, Ui.dp(c, 12)) }
        numberView = Ui.text(c, "", 34f, Ui.color(c, R.color.k_ink)).apply {
            gravity = Gravity.CENTER
            minHeight = Ui.dp(c, 52)
            letterSpacing = 0.04f
            setOnLongClickListener { pasteNumber(); true }
        }
        box.addView(numberView, Ui.lp())
        matchView = Ui.text(c, "Type a number, or long-press here to paste", 13f, Ui.color(c, R.color.k_muted)).apply { gravity = Gravity.CENTER }
        box.addView(matchView, Ui.lp())

        val keys = listOf(
            "1" to "", "2" to "ABC", "3" to "DEF",
            "4" to "GHI", "5" to "JKL", "6" to "MNO",
            "7" to "PQRS", "8" to "TUV", "9" to "WXYZ",
            "*" to "", "0" to "+", "#" to "",
        )
        val grid = Ui.vbox(c).apply { setPadding(0, Ui.dp(c, 14), 0, 0) }
        for (row in keys.chunked(3)) {
            val r = Ui.hbox(c).apply { gravity = Gravity.CENTER }
            for ((d, letters) in row) r.addView(key(d, letters))
            grid.addView(r)
        }
        box.addView(grid)

        val actions = Ui.hbox(c).apply { gravity = Gravity.CENTER; setPadding(0, Ui.dp(c, 10), 0, 0) }
        actions.addView(View(c), LinearLayout.LayoutParams(Ui.dp(c, 76), 1))
        val callBtn = FrameLayout(c).apply {
            background = Ui.pressable(Ui.color(c, R.color.k_call), Ui.dp(c, 36).toFloat(), 0x44FFFFFF)
            elevation = Ui.dp(c, 4).toFloat()
            addView(Ui.icon(c, R.drawable.ic_call, Color.WHITE, 30).apply {
                layoutParams = FrameLayout.LayoutParams(Ui.dp(c, 30), Ui.dp(c, 30), Gravity.CENTER)
            })
            setOnClickListener {
                it.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                if (digits.isEmpty()) {
                    // Like a phone: an empty dial pad recalls the last number.
                    val last = store.recent.optJSONObject(0)?.optString("customer").orEmpty()
                    if (last.isNotEmpty()) { digits.append(last.filter { ch -> ch.isDigit() || ch == '+' }); updateNumber() }
                } else startCall(digits.toString())
            }
        }
        actions.addView(callBtn, LinearLayout.LayoutParams(Ui.dp(c, 72), Ui.dp(c, 72)).apply { marginStart = Ui.dp(c, 18); marginEnd = Ui.dp(c, 18) })
        val back = Ui.icon(c, R.drawable.ic_backspace, Ui.color(c, R.color.k_muted), 28).apply {
            setPadding(Ui.dp(c, 22), Ui.dp(c, 22), Ui.dp(c, 22), Ui.dp(c, 22))
            layoutParams = LinearLayout.LayoutParams(Ui.dp(c, 76), Ui.dp(c, 72))
            setOnClickListener { if (digits.isNotEmpty()) { digits.deleteCharAt(digits.length - 1); updateNumber() } }
            setOnLongClickListener { digits.clear(); updateNumber(); true }
        }
        actions.addView(back)
        box.addView(actions)
        return android.widget.ScrollView(c).apply { addView(box); isFillViewport = true }
    }

    private fun key(d: String, letters: String): View {
        val c = this
        val v = Ui.vbox(c).apply {
            gravity = Gravity.CENTER
            background = Ui.pressable(Ui.color(c, R.color.k_card), Ui.dp(c, 36).toFloat())
            elevation = Ui.dp(c, 1).toFloat()
            addView(Ui.text(c, d, 28f, Ui.color(c, R.color.k_ink)).apply { gravity = Gravity.CENTER })
            if (letters.isNotEmpty()) addView(Ui.text(c, letters, 10f, Ui.color(c, R.color.k_muted)).apply { gravity = Gravity.CENTER; letterSpacing = 0.15f })
            setOnClickListener {
                it.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                if (digits.length < 16) { digits.append(d); updateNumber() }
            }
            if (d == "0") setOnLongClickListener { if (digits.isEmpty()) { digits.append('+'); updateNumber() }; true }
        }
        v.layoutParams = LinearLayout.LayoutParams(Ui.dp(c, 72), Ui.dp(c, 72)).apply { setMargins(Ui.dp(c, 14), Ui.dp(c, 6), Ui.dp(c, 14), Ui.dp(c, 6)) }
        return v
    }

    private fun updateNumber() {
        numberView.text = pretty(digits.toString())
        val name = if (digits.length >= 10) store.customerName(digits.toString()) else null
        matchView.text = when {
            name != null -> name
            digits.isEmpty() -> "Type a number, or long-press here to paste"
            else -> ""
        }
        matchView.setTextColor(Ui.color(this, if (name != null) R.color.k_primary else R.color.k_muted))
    }

    private fun pasteNumber() {
        val cm = getSystemService(CLIPBOARD_SERVICE) as android.content.ClipboardManager
        val t = cm.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString().orEmpty()
        val clean = t.filter { it.isDigit() || it == '+' }
        if (clean.length >= 6) { digits.clear(); digits.append(clean.take(16)); updateNumber() }
        else Toast.makeText(this, "No phone number on the clipboard", Toast.LENGTH_SHORT).show()
    }

    // ---------------------------------------------------------------- customers tab

    private var shownCustomers: List<Pair<String, String>> = emptyList()

    private fun buildCustomersTab(): View {
        val c = this
        val box = Ui.vbox(c).apply { setPadding(Ui.dp(c, 14), Ui.dp(c, 12), Ui.dp(c, 14), 0) }
        val search = EditText(c).apply {
            hint = "Search name or number"
            setSingleLine()
            background = Ui.rounded(Ui.color(c, R.color.k_card), Ui.dp(c, 24).toFloat(), Ui.color(c, R.color.k_line), Ui.dp(c, 1))
            setPadding(Ui.dp(c, 18), Ui.dp(c, 12), Ui.dp(c, 18), Ui.dp(c, 12))
            addTextChangedListener(object : TextWatcher {
                override fun afterTextChanged(s: Editable?) = filterCustomers(s.toString())
                override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, d: Int) {}
                override fun onTextChanged(s: CharSequence?, a: Int, b: Int, d: Int) {}
            })
        }
        box.addView(search, Ui.lp())
        customersList = ListView(c).apply { divider = null; setPadding(0, Ui.dp(c, 8), 0, Ui.dp(c, 8)); clipToPadding = false }
        box.addView(customersList, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        filterCustomers("")
        return box
    }

    private fun filterCustomers(q: String) {
        val ql = q.trim().lowercase()
        val qd = ql.filter { it.isDigit() }
        val out = mutableListOf<Pair<String, String>>()
        val cs = store.customers
        for (i in 0 until cs.length()) {
            val o = cs.getJSONObject(i)
            val name = o.optString("name")
            val phone = o.optString("phone")
            if (ql.isEmpty() || name.lowercase().contains(ql) || (qd.length >= 3 && phone.contains(qd))) out += name to phone
            if (out.size >= 300) break
        }
        shownCustomers = out
        customersList.adapter = rowsAdapter(out.size, empty = if (cs.length() == 0) "No customers yet. They come from the office switch." else "Nothing matches.") { i, row ->
            val (name, phone) = out[i]
            personRow(row, name.ifEmpty { phone }, if (name.isEmpty()) "" else pretty(phone), null) { startCall(phone, name) }
        }
    }

    // ---------------------------------------------------------------- recent tab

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
            val who = o.optString("name").ifEmpty { pretty(o.optString("customer")) }
            personRow(row, who, (if (inbound) "Incoming · " else "Outgoing · ") + ago(o.optString("startedAt")), if (inbound) R.drawable.ic_in else R.drawable.ic_out) {
                startCall(o.optString("customer"), o.optString("name"))
            }
        }
        filterCustomers("")
    }

    // ---------------------------------------------------------------- recordings tab

    private fun buildRecordingsTab(): View {
        val c = this
        val box = Ui.vbox(c).apply { setPadding(Ui.dp(c, 14), Ui.dp(c, 10), Ui.dp(c, 14), 0) }
        val top = Ui.hbox(c)
        top.addView(Ui.text(c, "Your recorded calls", 15f, Ui.color(c, R.color.k_ink), true), Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        recordingsProgress = ProgressBar(c).apply { visibility = View.GONE; layoutParams = LinearLayout.LayoutParams(Ui.dp(c, 22), Ui.dp(c, 22)) }
        top.addView(recordingsProgress)
        top.addView(Ui.text(c, "Refresh", 14f, Ui.color(c, R.color.k_primary), true).apply {
            setPadding(Ui.dp(c, 12), Ui.dp(c, 8), Ui.dp(c, 4), Ui.dp(c, 8))
            setOnClickListener { loadRecordings() }
        })
        box.addView(top)
        recordingsState = Ui.text(c, "", 13f, Ui.color(c, R.color.k_muted))
        box.addView(recordingsState)
        recordingsList = ListView(c).apply { divider = null; setPadding(0, Ui.dp(c, 6), 0, Ui.dp(c, 8)); clipToPadding = false }
        box.addView(recordingsList, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        return box
    }

    private fun loadRecordings() {
        recordingsProgress.visibility = View.VISIBLE
        recordingsState.text = "Loading from the office switch…"
        thread {
            try {
                val list = Api(store).recordings().optJSONArray("recordings") ?: JSONArray()
                runOnUiThread {
                    recordings = list
                    recordingsState.text = if (list.length() == 0) "No recordings yet. Recordings appear a few minutes after a call." else "${list.length()} recordings · tap ▶ to play, ⬇ to save"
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
            val who = o.optString("customer_name").takeIf { it.isNotBlank() && it != "null" } ?: pretty(other)
            val secs = o.optInt("duration_s", 0)
            val sub = "${when_(o.optString("started_at"))} · ${secs / 60}:${String.format("%02d", secs % 60)}"
            personRow(row, who, sub, if (inbound) R.drawable.ic_in else R.drawable.ic_out, null)
            val actions = Ui.hbox(this)
            actions.addView(roundButton(if (playingId == id) R.drawable.ic_pause else R.drawable.ic_play, R.color.k_primary) { togglePlay(id) })
            actions.addView(roundButton(R.drawable.ic_download, R.color.k_muted) { saveRecording(id, who) })
            row.addView(actions)
        }
    }

    private fun roundButton(icon: Int, tint: Int, onClick: () -> Unit) = ImageView(this).apply {
        setImageResource(icon)
        imageTintList = android.content.res.ColorStateList.valueOf(Ui.color(context, tint))
        background = Ui.pressable(0xFFF1F5F9.toInt(), Ui.dp(context, 20).toFloat())
        setPadding(Ui.dp(context, 9), Ui.dp(context, 9), Ui.dp(context, 9), Ui.dp(context, 9))
        layoutParams = LinearLayout.LayoutParams(Ui.dp(context, 40), Ui.dp(context, 40)).apply { marginStart = Ui.dp(context, 6) }
        setOnClickListener { onClick() }
    }

    private fun recordingFile(id: String) = File(cacheDir, "rec-$id.mp3")

    private fun fetchRecording(id: String): File {
        val f = recordingFile(id)
        if (!f.exists() || f.length() == 0L) Api(store).download("/api/app/recordings/$id/audio", f)
        return f
    }

    private fun togglePlay(id: String) {
        if (playingId == id) {
            player?.release(); player = null; playingId = null; drawRecordings(); return
        }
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
                        prepare()
                        start()
                    }
                }
            } catch (e: Exception) {
                runOnUiThread {
                    playingId = null; drawRecordings()
                    Toast.makeText(this, "Couldn't play: ${e.message ?: e.javaClass.simpleName}", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun saveRecording(id: String, who: String) {
        Toast.makeText(this, "Saving…", Toast.LENGTH_SHORT).show()
        thread {
            try {
                val f = fetchRecording(id)
                val name = "Kondaas-${who.filter { it.isLetterOrDigit() }.take(20)}-$id.mp3"
                val where = Recordings.saveToDownloads(this, f, name)
                runOnUiThread { Toast.makeText(this, "Saved to $where", Toast.LENGTH_LONG).show() }
            } catch (e: Exception) {
                runOnUiThread { Toast.makeText(this, "Couldn't save: ${e.message ?: e.javaClass.simpleName}", Toast.LENGTH_LONG).show() }
            }
        }
    }

    // ---------------------------------------------------------------- rows

    private fun rowsAdapter(count: Int, empty: String, bind: (Int, LinearLayout) -> Unit) = object : BaseAdapter() {
        override fun getCount() = if (count == 0 && empty.isNotEmpty()) 1 else count
        override fun getItem(p: Int) = p
        override fun getItemId(p: Int) = p.toLong()
        override fun getView(p: Int, convertView: View?, parent: ViewGroup): View {
            if (count == 0) return Ui.text(this@MainActivity, empty, 14f, Ui.color(this@MainActivity, R.color.k_muted)).apply {
                gravity = Gravity.CENTER; setPadding(0, Ui.dp(context, 48), 0, 0)
            }
            val row = Ui.hbox(this@MainActivity).apply {
                background = Ui.pressable(Ui.color(context, R.color.k_card), Ui.dp(context, 14).toFloat())
                setPadding(Ui.dp(context, 12), Ui.dp(context, 10), Ui.dp(context, 10), Ui.dp(context, 10))
                layoutParams = android.widget.AbsListView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            }
            val wrap = FrameLayout(this@MainActivity).apply { setPadding(0, Ui.dp(context, 4), 0, Ui.dp(context, 4)); addView(row) }
            bind(p, row)
            if (convertView == null && p < 12) Ui.fadeIn(wrap, p * 25L)
            return wrap
        }
    }

    private fun personRow(row: LinearLayout, title: String, sub: String, dirIcon: Int?, onCall: (() -> Unit)?) {
        val c = this
        row.addView(Ui.avatar(c, title))
        val texts = Ui.vbox(c).apply { setPadding(Ui.dp(c, 12), 0, Ui.dp(c, 8), 0) }
        texts.addView(Ui.text(c, title, 15f, Ui.color(c, R.color.k_ink), true).apply { maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END })
        if (sub.isNotEmpty() || dirIcon != null) {
            val line = Ui.hbox(c)
            if (dirIcon != null) line.addView(Ui.icon(c, dirIcon, Ui.color(c, if (dirIcon == R.drawable.ic_in) R.color.k_primary else R.color.k_accent), 14))
            line.addView(Ui.text(c, " $sub", 12f, Ui.color(c, R.color.k_muted)))
            texts.addView(line)
        }
        row.addView(texts, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        if (onCall != null) {
            row.addView(roundButton(R.drawable.ic_call, R.color.k_call) { onCall() })
            row.setOnClickListener { onCall() }
        }
    }

    // ---------------------------------------------------------------- calling

    private fun startCall(number: String, name: String? = null) {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CALL_PHONE) != PackageManager.PERMISSION_GRANTED) {
            askPermissions()
            Toast.makeText(this, R.string.need_call_permission, Toast.LENGTH_LONG).show()
            return
        }
        if (!Phone.valid(number)) {
            Toast.makeText(this, "That doesn't look like a phone number", Toast.LENGTH_SHORT).show()
            return
        }
        startActivity(
            Intent(this, CallStatusActivity::class.java)
                .putExtra("customer", Phone.clean(number))
                .putExtra("name", name ?: store.customerName(number) ?: "")
        )
        digits.clear()
        updateNumber()
    }

    // ---------------------------------------------------------------- header, status, settings

    private fun refreshHeader() {
        val u = store.user
        val num = u.optString("vonage_number").takeIf { it.isNotBlank() && it != "null" }
        subtitle.text = "${u.optString("name")} · ${num?.let { pretty(it) } ?: "no company number"} · v${BuildConfig.VERSION_NAME}"
        val s = u.optString("status", "available")
        statusChip.text = "● " + (statuses.firstOrNull { it.first == s }?.second ?: s)
        val col = when (s) { "available" -> 0xFF22C55E.toInt(); "busy" -> 0xFFF59E0B.toInt(); "offline" -> 0xFFEF4444.toInt(); else -> 0xFF94A3B8.toInt() }
        statusChip.background = Ui.rounded(0x33FFFFFF, Ui.dp(this, 14).toFloat(), col, Ui.dp(this, 1))
    }

    private fun pickStatus() {
        AlertDialog.Builder(this).setTitle("Your status")
            .setItems(statuses.map { it.second }.toTypedArray()) { _, i ->
                val s = statuses[i].first
                thread {
                    try {
                        Api(store).setStatus(s)
                        store.user = store.user.put("status", s)
                        runOnUiThread { refreshHeader() }
                    } catch (e: Exception) {
                        runOnUiThread { Toast.makeText(this, getString(R.string.status_offline), Toast.LENGTH_LONG).show() }
                    }
                }
            }.show()
    }

    private fun settingsMenu() {
        val items = arrayOf("Refresh", "Connection check", "App network settings", "Sign out")
        AlertDialog.Builder(this).setTitle("Settings").setItems(items) { _, which ->
            when (which) {
                0 -> onResume()
                1 -> connectionCheck(this, store.server)
                2 -> openAppSettings(this)
                3 -> AlertDialog.Builder(this).setMessage(R.string.sign_out_confirm)
                    .setPositiveButton("Sign out") { _, _ -> signOut() }.setNegativeButton("Cancel", null).show()
            }
        }.show()
    }

    private fun askPermissions() {
        val wanted = mutableListOf(Manifest.permission.CALL_PHONE, Manifest.permission.READ_PHONE_STATE, Manifest.permission.READ_CALL_LOG)
        if (Build.VERSION.SDK_INT >= 33) wanted += Manifest.permission.POST_NOTIFICATIONS
        val missing = wanted.filter { ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty()) requestPermissions(missing.toTypedArray(), 1)
    }

    private fun signOut() {
        store.signOut()
        startActivity(Intent(this, LoginActivity::class.java))
        finish()
    }

    companion object {
        const val TAB_DIAL = 1
        const val TAB_CUSTOMERS = 2
        const val TAB_RECENT = 3
        const val TAB_RECORDINGS = 4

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

/** Shows which network the phone uses and whether the switch answers on Wi-Fi and on the default network. */
fun connectionCheck(a: android.app.Activity, server: String) {
    val dlg = AlertDialog.Builder(a).setTitle("Connection check").setMessage("Checking…").setPositiveButton("OK", null).show()
    thread {
        val text = Net.check(a, server.ifEmpty { "(no address)" })
        a.runOnUiThread { dlg.setMessage(text) }
    }
}

/** Opens this app's system settings page (where OPPO/ColorOS keeps per-app Wi-Fi and data switches). */
fun openAppSettings(a: android.app.Activity) {
    a.startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:" + a.packageName)))
}
