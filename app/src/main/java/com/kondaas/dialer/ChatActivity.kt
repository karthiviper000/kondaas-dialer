package com.kondaas.dialer

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.Executors
import kotlin.concurrent.thread

/** One chat: private, team, group or announcements. */
class ChatActivity : SizedActivity() {
    private lateinit var store: Store
    private var id = 0
    private var with = 0
    private var kind = ""
    private val messages = sortedMapOf<Int, JSONObject>()
    private var more = true
    private var loading = false
    private var built = false
    private var shown = ""
    private var reply: JSONObject? = null
    private lateinit var list: LinearLayout
    private lateinit var scroll: ScrollView
    private lateinit var state: TextView
    private lateinit var older: TextView
    private lateinit var bottom: LinearLayout
    private lateinit var title: TextView
    private lateinit var under: TextView
    private lateinit var infoBtn: TextView
    private lateinit var quote: LinearLayout
    private lateinit var work: TextView
    private var field: EditText? = null
    private var team: () -> String = { "" }
    private val files = Executors.newSingleThreadExecutor()
    private val onNews: () -> Unit = { load() }
    private fun toast(s: String?) = Toast.makeText(this, s ?: "Something went wrong", Toast.LENGTH_LONG).show()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(this)
        if (!store.signedIn) { finish(); return }
        Pal.load(store)
        id = intent.getIntExtra("id", 0); with = intent.getIntExtra("with", 0)
        camera = savedInstanceState?.getString("camera")?.let { File(it) }
        window.statusBarColor = Pal.primaryDark; window.navigationBarColor = Pal.card
        val c = this
        val root = Ui.vbox(c)
        val head = Ui.hbox(c).apply { setBackgroundColor(if (Pal.t.snow) 0x66070C20 else Pal.header); setPadding(Ui.dp(c, 6), Ui.dp(c, 10), Ui.dp(c, 12), Ui.dp(c, 10)) }
        head.addView(Ui.text(c, "‹", 32f, Color.WHITE).apply { gravity = Gravity.CENTER; contentDescription = "Back"; setOnClickListener { finish() } }, LinearLayout.LayoutParams(Ui.dp(c, 48), Ui.dp(c, 48)))
        title = Ui.text(c, intent.getStringExtra("name") ?: "", 18f, Color.WHITE, true).apply { maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END }
        under = Ui.text(c, "Admins can read this chat.", 11.5f, 0xCCFFFFFF.toInt()).apply { maxLines = 2; ellipsize = android.text.TextUtils.TruncateAt.END }
        head.addView(Ui.vbox(c).apply { addView(title); addView(under) }, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        infoBtn = Ui.text(c, "Group", 14f, Color.WHITE, true).apply { visibility = View.GONE; setPadding(Ui.dp(c, 14), Ui.dp(c, 10), Ui.dp(c, 14), Ui.dp(c, 10)); background = Ui.pressable(0x33FFFFFF, Ui.dp(c, 20).toFloat(), 0x44FFFFFF); setOnClickListener { People.group(c, store, id) { gone -> if (gone) finish() else load() } } }
        head.addView(infoBtn)
        if (intent.getBooleanExtra("call", false)) head.addView(Ui.icon(c, R.drawable.ic_call, Color.WHITE).apply {
            setPadding(Ui.dp(c, 12), Ui.dp(c, 12), Ui.dp(c, 12), Ui.dp(c, 12)); contentDescription = "Call ${title.text}"
            layoutParams = LinearLayout.LayoutParams(Ui.dp(c, 48), Ui.dp(c, 48))
            setOnClickListener { startActivity(Intent(c, MainActivity::class.java).putExtra("callColleague", with).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)); finish() }
        })
        root.addView(head)
        list = Ui.vbox(c).apply { setPadding(Ui.dp(c, 12), Ui.dp(c, 8), Ui.dp(c, 12), Ui.dp(c, 10)) }
        older = Ui.text(c, "Show older messages", 13f, Pal.primary, true).apply { gravity = Gravity.CENTER; setPadding(0, Ui.dp(c, 12), 0, Ui.dp(c, 12)); visibility = View.GONE; setOnClickListener { load(older = true) } }
        state = Ui.text(c, "Loading…", 13f, Pal.muted).apply { gravity = Gravity.CENTER; setPadding(0, Ui.dp(c, 12), 0, Ui.dp(c, 12)) }
        scroll = ScrollView(c).apply { isFillViewport = true; addView(Ui.vbox(c).apply { gravity = Gravity.BOTTOM; addView(older); addView(state); addView(list) }) }
        scroll.addOnLayoutChangeListener { _, _, t, _, b, _, ot, _, ob -> if (b - t < ob - ot) scroll.post { scroll.fullScroll(View.FOCUS_DOWN); field?.requestFocus() } } // the keyboard opened
        root.addView(scroll, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        work = Ui.text(c, "", 13f, Pal.ink).apply { visibility = View.GONE; gravity = Gravity.CENTER; setBackgroundColor(Pal.card); setPadding(0, Ui.dp(c, 8), 0, 0) }
        root.addView(work, Ui.lp())
        quote = Ui.hbox(c).apply { visibility = View.GONE; setBackgroundColor(Pal.card); setPadding(Ui.dp(c, 16), Ui.dp(c, 8), Ui.dp(c, 6), 0) }
        root.addView(quote, Ui.lp())
        bottom = Ui.hbox(c).apply { setBackgroundColor(Pal.card); setPadding(Ui.dp(c, 4), Ui.dp(c, 8), Ui.dp(c, 8), Ui.dp(c, 8)); visibility = View.GONE }
        root.addView(bottom)
        setContentView(FrameLayout(c).apply { setBackgroundColor(Pal.bg); if (Pal.t.snow) addView(WinterView(c)); addView(root) })
    }
    override fun onResume() { super.onResume(); ChatHub.openChat = id; ChatHub.clearNotice(this, id); if (store.signedIn) { ChatHub.add(this, onNews); load() } }
    override fun onPause() { super.onPause(); ChatHub.openChat = 0; ChatHub.remove(onNews) }
    override fun onDestroy() { player?.release(); player = null; stopRecording(false); super.onDestroy() }
    override fun onSaveInstanceState(o: Bundle) { super.onSaveInstanceState(o); o.putString("camera", camera?.path) }

    private fun load(older: Boolean = false) {
        if (loading && older) return
        loading = true
        val before = if (older) messages.keys.firstOrNull() ?: 0 else 0
        thread {
            try {
                val r = Api(store).chat(id, before)
                runOnUiThread { loading = false; if (!isDestroyed) show(r, older) }
            } catch (e: Exception) { runOnUiThread { loading = false; if (e is ApiException && e.status == 404) { toast(e.message); finish() } else if (messages.isEmpty()) { state.visibility = View.VISIBLE; state.text = if (e is ApiException) e.message else "No connection. Messages load again when the internet is back." } } }
        }
    }

    private fun ago(iso: String) = MainActivity.ago(iso)
    private fun show(r: JSONObject, older: Boolean) {
        val got = r.getJSONArray("messages"); val before = messages.size; val top = messages.keys.lastOrNull() ?: 0
        kind = r.optString("kind"); if (kind != "dm") title.text = r.optString("name")
        infoBtn.visibility = if (kind == "group") View.VISIBLE else View.GONE
        val p = (0 until store.people.length()).map { store.people.getJSONObject(it) }.firstOrNull { it.getInt("id") == r.optInt("with") }
        under.text = when (kind) {
            "dm" -> listOfNotNull(if (p == null) null else if (p.optBoolean("online")) "Online" else if (p.isNull("seen")) null else "Last seen " + ago(p.optString("seen")), p?.takeIf { !it.isNull("about") }?.optString("about"), "Admins can read this chat").joinToString(" · ")
            "news" -> "From IT and team leads"
            else -> r.optInt("people").let { if (it == 1) "1 person" else "$it people" } + " · Admins can read this chat"
        }
        for (i in 0 until got.length()) got.getJSONObject(i).let { messages[it.getInt("id")] = it }
        if (older || before == 0) more = got.length() == 60
        state.visibility = if (messages.isEmpty()) View.VISIBLE else View.GONE
        if (messages.isEmpty()) state.text = if (kind == "news") "No announcements yet." else "No messages yet. Say hello 👋"
        this.older.visibility = if (more && messages.isNotEmpty()) View.VISIBLE else View.GONE
        if (!built && r.optBoolean("canWrite")) writer(kind == "news")
        built = true
        val now = messages.values.joinToString { it.toString() }
        if (now == shown) return
        shown = now
        val atEnd = scroll.getChildAt(0).height - scroll.scrollY - scroll.height < Ui.dp(this, 120); val height = list.height; val y = scroll.scrollY
        draw()
        val mineNew = messages.isNotEmpty() && messages.keys.last() > top && messages.getValue(messages.keys.last()).optBoolean("mine")
        scroll.post { if (older) scroll.scrollTo(0, scroll.scrollY + list.height - height) else if (atEnd || before == 0 || mineNew) { scroll.fullScroll(View.FOCUS_DOWN); field?.requestFocus() } else scroll.scrollTo(0, y) }
    }

    // ================================================================ messages

    private val time = DateTimeFormatter.ofPattern("h:mm a").withZone(ZoneId.systemDefault())
    private val date = DateTimeFormatter.ofPattern("EEE, d MMM").withZone(ZoneId.systemDefault())
    private fun grey(s: String) = Ui.text(this, s, 12f, Pal.muted).apply { gravity = Gravity.CENTER; setPadding(Ui.dp(context, 20), Ui.dp(context, 8), Ui.dp(context, 20), Ui.dp(context, 5)) }

    private fun draw() {
        val c = this; list.removeAllViews(); var day = ""; var from = ""
        for (m in messages.values) {
            val at = try { Instant.parse(m.optString("at")) } catch (_: Exception) { Instant.now() }
            val d = date.format(at); val mine = m.optBoolean("mine"); val gone = m.optBoolean("deleted")
            if (d != day) { list.addView(grey(d), Ui.lp()); day = d; from = "" }
            if (m.optBoolean("sys")) { list.addView(grey(m.optString("text")), Ui.lp()); from = ""; continue }
            val inkc = if (mine) (if (Pal.dark) 0xFF04261C.toInt() else Color.WHITE) else Pal.ink
            val box = Ui.vbox(c).apply {
                val big = Ui.dp(c, 18).toFloat(); val small = Ui.dp(c, 5).toFloat()
                background = GradientDrawable().apply { setColor(if (mine) Pal.primary else Pal.card); cornerRadii = if (mine) floatArrayOf(big, big, small, small, big, big, big, big) else floatArrayOf(small, small, big, big, big, big, big, big) }
                setPadding(Ui.dp(c, 12), Ui.dp(c, 8), Ui.dp(c, 12), Ui.dp(c, 7))
            }
            val who = m.optString("from")
            if (!mine && kind != "dm" && who != from) box.addView(Ui.text(c, who, 12f, Pal.accent, true))
            from = if (mine) "" else who
            if (!m.isNull("team")) box.addView(Ui.text(c, "Only team ${m.optString("team")}", 11f, inkc).apply { alpha = .7f })
            m.optJSONObject("reply")?.let { q ->
                box.addView(Ui.vbox(c).apply { background = Ui.rounded(0x22000000, Ui.dp(c, 8).toFloat()); setPadding(Ui.dp(c, 10), Ui.dp(c, 5), Ui.dp(c, 10), Ui.dp(c, 6)); addView(Ui.text(c, q.optString("from"), 11f, inkc, true)); addView(Ui.text(c, q.optString("text"), 13f, inkc).apply { maxLines = 2; ellipsize = android.text.TextUtils.TruncateAt.END; maxWidth = wide }) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { bottomMargin = Ui.dp(c, 5) })
            }
            m.optJSONObject("media")?.let { box.addView(media(it, inkc)) }
            val text = m.optString("text")
            if (gone) box.addView(Ui.text(c, "Message deleted", 14.5f, inkc).apply { setTypeface(null, Typeface.ITALIC); alpha = .7f })
            else if (text.isNotEmpty()) box.addView(Ui.text(c, text, if (Emoji.only(text)) 34f else 15.5f, inkc).apply { maxWidth = wide; autoLinkMask = android.text.util.Linkify.WEB_URLS; setLinkTextColor(inkc); this.text = text })
            val foot = android.text.SpannableStringBuilder(time.format(at))
            if (mine && !gone) {
                val s = m.optString("state"); foot.append(if (s == "sent") "  ✓" else "  ✓✓")
                if (s == "read") foot.setSpan(android.text.style.ForegroundColorSpan(if (Pal.dark) 0xFF0038B8.toInt() else 0xFF9BD0FF.toInt()), foot.length - 2, foot.length, 0)
            }
            box.addView(Ui.text(c, foot, 11f, inkc).apply { gravity = Gravity.END; if (m.optString("state") != "read") alpha = .75f; contentDescription = "${time.format(at)} ${m.optString("state").takeIf { mine } ?: ""}" }, Ui.lp())
            val col = Ui.vbox(c); val side = if (mine) Gravity.END else Gravity.START
            col.addView(box, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { gravity = side })
            val rx = m.optJSONArray("reactions")
            if (rx != null && rx.length() > 0) col.addView(Ui.hbox(c).apply { for (i in 0 until rx.length()) { val x = rx.getJSONObject(i); addView(Ui.text(c, x.optString("e") + if (x.optInt("n") > 1) " ${x.optInt("n")}" else "", 13f, Pal.ink).apply { background = Ui.rounded(Pal.keyBg, Ui.dp(c, 13).toFloat(), if (x.optBoolean("mine")) Pal.primary else Pal.line, Ui.dp(c, 1)); setPadding(Ui.dp(c, 9), Ui.dp(c, 3), Ui.dp(c, 9), Ui.dp(c, 3)); setOnClickListener { react(m, if (x.optBoolean("mine")) "" else x.optString("e")) } }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginEnd = Ui.dp(c, 4) }) } }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { gravity = side; topMargin = Ui.dp(c, 2) })
            if (!gone) { val menu = View.OnLongClickListener { it.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS); options(m); true }; box.setOnLongClickListener(menu); for (i in 0 until box.childCount) box.getChildAt(i).setOnLongClickListener(menu) }
            list.addView(col, Ui.lp().apply { topMargin = Ui.dp(c, 4) })
        }
    }
    private val wide by lazy { (resources.displayMetrics.widthPixels * .72f).toInt() }

    private fun media(m: JSONObject, inkc: Int): View {
        val c = this; val k = m.optString("kind"); val have = Media.has(c, m); val here = have || m.optBoolean("here")
        val label = when (k) { "image" -> "Photo"; "video" -> "Video"; "audio" -> "Voice message"; else -> m.optString("name") }
        if (k == "image" || k == "video") {
            val w = m.optInt("w").takeIf { it > 0 } ?: 4; val h = m.optInt("h").takeIf { it > 0 } ?: 3
            val pw = if (h > w) (wide * .74f).toInt() else wide; val ph = (pw.toFloat() * h / w).toInt().coerceIn(Ui.dp(c, 90), Ui.dp(c, 340))
            val img = ImageView(c).apply { scaleType = ImageView.ScaleType.CENTER_CROP; setImageBitmap(Media.ready(Media.file(c, m)) ?: Media.thumb(m)); setBackgroundColor(0x33000000); clipToOutline = true; outlineProvider = object : android.view.ViewOutlineProvider() { override fun getOutline(v: View, o: android.graphics.Outline) = o.setRoundRect(0, 0, v.width, v.height, Ui.dp(c, 12).toFloat()) }; contentDescription = label }
            val f = FrameLayout(c).apply { addView(img, FrameLayout.LayoutParams(pw, ph)) }
            val note = Ui.text(c, if (!here) "No longer on the switch" else if (k == "video") "▶  ${Media.clock(m.optInt("secs"))}" else "", 13f, Color.WHITE, true).apply { background = Ui.rounded(0x99000000.toInt(), Ui.dp(c, 16).toFloat()); setPadding(Ui.dp(c, 12), Ui.dp(c, 6), Ui.dp(c, 12), Ui.dp(c, 6)); visibility = if (text.isEmpty()) View.GONE else View.VISIBLE }
            f.addView(note, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
            if (k == "image" && here && Media.ready(Media.file(c, m)) == null) files.execute { try { val b = Media.picture(Media.fetch(c, store, m)); runOnUiThread { img.setImageBitmap(b) } } catch (_: Exception) { } }
            f.setOnClickListener {
                if (!here) toast("This $label is no longer on the switch. Ask for it again.")
                else if (k == "image") thread { try { val p = Media.fetch(c, store, m).path; runOnUiThread { startActivity(Intent(c, PhotoActivity::class.java).putExtra("path", p)) } } catch (e: Exception) { runOnUiThread { toast(e.message) } } }
                else openFile(m, note)
            }
            f.layoutParams = LinearLayout.LayoutParams(pw, ph).apply { bottomMargin = Ui.dp(c, 5) }
            return f
        }
        val row = Ui.hbox(c).apply { minimumHeight = Ui.dp(c, 48) }
        val icon = Ui.text(c, if (k == "audio") (if (playing == m.optString("id")) "❚❚" else "▶") else "📎", 18f, inkc, true).apply { gravity = Gravity.CENTER; background = Ui.circle(0x26000000) }
        row.addView(icon, LinearLayout.LayoutParams(Ui.dp(c, 42), Ui.dp(c, 42)))
        val sub = Ui.text(c, if (!here) "No longer on the switch" else if (k == "audio") Media.clock(m.optInt("secs")) else Media.size(m.optLong("size")), 12f, inkc).apply { alpha = .75f }
        row.addView(Ui.vbox(c).apply { setPadding(Ui.dp(c, 11), 0, Ui.dp(c, 6), 0); addView(Ui.text(c, label, 14.5f, inkc, true).apply { maxWidth = wide - Ui.dp(c, 60); maxLines = 2 }); addView(sub) })
        row.setOnClickListener { if (!here) toast("This is no longer on the switch. Ask for it again.") else if (k == "audio") play(m, icon) else openFile(m, sub) }
        if (k == "audio" && here && !have) files.execute { try { Media.fetch(c, store, m) } catch (_: Exception) { } }
        return row
    }
    private fun openFile(m: JSONObject, note: TextView) {
        val was = note.text; if (!Media.has(this, m)) note.text = "Loading…"
        thread { try { val f = Media.fetch(this, store, m); runOnUiThread { note.text = was; try { Media.view(this, f, m.optString("mime")) } catch (_: Exception) { toast("No app on this phone opens this file. Long-press it to save it.") } } } catch (e: Exception) { runOnUiThread { note.text = was; toast(if (e is ApiException) e.message else "No connection. Try again.") } } }
    }
    private var player: MediaPlayer? = null
    private var playing = ""
    private fun play(m: JSONObject, icon: TextView) {
        val mid = m.optString("id"); val again = playing == mid
        player?.release(); player = null; playing = ""
        for (i in lastIcon) i.text = "▶"; lastIcon.clear()
        if (again) return
        playing = mid; icon.text = "❚❚"; lastIcon += icon
        thread {
            try {
                val f = Media.fetch(this, store, m)
                runOnUiThread { if (playing == mid) player = MediaPlayer().apply { setDataSource(f.path); setOnCompletionListener { playing = ""; for (i in lastIcon) i.text = "▶"; lastIcon.clear() }; prepare(); start() } }
            } catch (e: Exception) { runOnUiThread { playing = ""; icon.text = "▶"; toast(if (e is ApiException) e.message else "Couldn't play it.") } }
        }
    }
    private val lastIcon = mutableListOf<TextView>()

    private fun act(work: () -> Unit) = thread { try { work(); runOnUiThread { load() } } catch (e: Exception) { runOnUiThread { toast(if (e is ApiException) e.message else "No connection. Try again.") } } }
    private fun react(m: JSONObject, e: String) = act { Api(store).post("/api/app/message/${m.getInt("id")}/react", JSONObject().put("emoji", e)) }

    /** Long press: reactions on top, then what can be done with the message. */
    private fun options(m: JSONObject) {
        val c = this; val mine = m.optBoolean("mine"); val med = m.optJSONObject("media")
        lateinit var d: AlertDialog
        val row = Ui.hbox(c).apply { gravity = Gravity.CENTER; setPadding(Ui.dp(c, 8), Ui.dp(c, 14), Ui.dp(c, 8), Ui.dp(c, 4)) }
        for (e in Emoji.QUICK + "＋") row.addView(Ui.text(c, e, 27f, 0xFF333333.toInt()).apply { gravity = Gravity.CENTER; contentDescription = if (e == "＋") "More emojis" else e; setOnClickListener { d.dismiss(); if (e == "＋") Emoji.pick(c, false) { react(m, it) } else react(m, e) } }, LinearLayout.LayoutParams(0, Ui.dp(c, 48), 1f))
        val items = mutableListOf<Pair<String, () -> Unit>>()
        if (field != null) items += "Reply" to { quote(m) }
        if (m.optString("text").isNotEmpty()) items += "Copy text" to { getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("message", m.optString("text"))) }
        if (med != null && (Media.has(c, med) || med.optBoolean("here"))) {
            items += "Save to phone" to { thread { try { val ok = Media.save(c, Media.fetch(c, store, med), med); runOnUiThread { if (ok) toast("Saved in the Kondaas folder") } } catch (e: Exception) { runOnUiThread { toast(e.message) } } } }
            items += "Share" to { thread { try { val f = Media.fetch(c, store, med); runOnUiThread { Media.share(c, f, med.optString("mime")) } } catch (e: Exception) { runOnUiThread { toast(e.message) } } } }
        }
        if (mine) {
            items += "Who has read it" to { thread { try { val p = Api(store).get("/api/app/message/${m.getInt("id")}/info").getJSONArray("people"); val g = (0 until p.length()).map { p.getJSONObject(it) }.groupBy({ it.optString("state") }, { it.optString("name") }); runOnUiThread { AlertDialog.Builder(c).setTitle("Message info").setMessage(listOf("read" to "Read", "delivered" to "Delivered", "sent" to "Not delivered yet").joinToString("\n\n") { (k, t) -> "$t\n" + (g[k]?.joinToString(", ") ?: "Nobody") }).setPositiveButton("Close", null).show() } } catch (e: Exception) { runOnUiThread { toast(e.message) } } } }
            items += "Delete for everyone" to { AlertDialog.Builder(c).setMessage("Delete this message for everyone?").setPositiveButton("Delete") { _, _ -> act { Api(store).delete("/api/app/message/${m.getInt("id")}") } }.setNegativeButton("Cancel", null).show() }
        }
        d = AlertDialog.Builder(c).setCustomTitle(row).setItems(items.map { it.first }.toTypedArray()) { _, i -> items[i].second() }.show()
    }
    private fun quote(m: JSONObject?) {
        reply = m; quote.removeAllViews(); quote.visibility = if (m == null) View.GONE else View.VISIBLE
        if (m == null) return
        quote.addView(View(this).apply { setBackgroundColor(Pal.primary) }, LinearLayout.LayoutParams(Ui.dp(this, 3), Ui.dp(this, 36)))
        quote.addView(Ui.vbox(this).apply { setPadding(Ui.dp(context, 10), 0, 0, 0); addView(Ui.text(context, "Replying to " + if (m.optBoolean("mine")) "yourself" else m.optString("from"), 12f, Pal.primary, true)); addView(Ui.text(context, m.optString("text").ifEmpty { "Photo or file" }, 13f, Pal.muted).apply { maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END }) }, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        quote.addView(Ui.text(this, "✕", 18f, Pal.muted).apply { gravity = Gravity.CENTER; contentDescription = "Cancel reply"; setOnClickListener { quote(null) } }, LinearLayout.LayoutParams(Ui.dp(this, 44), Ui.dp(this, 40)))
        field?.requestFocus(); getSystemService(android.view.inputmethod.InputMethodManager::class.java).showSoftInput(field, 0)
    }

    // ================================================================ writing

    private fun round(icon: Int, tint: Int, fill: Int, label: String, go: () -> Unit) = Ui.icon(this, icon, tint).apply { background = Ui.pressable(fill, Ui.dp(context, 24).toFloat(), 0x33888888); contentDescription = label; setPadding(Ui.dp(context, 11), Ui.dp(context, 12), Ui.dp(context, 11), Ui.dp(context, 12)); layoutParams = LinearLayout.LayoutParams(Ui.dp(context, 46), Ui.dp(context, 48)).apply { gravity = Gravity.BOTTOM }; setOnClickListener { go() } }

    private fun writer(news: Boolean) {
        val c = this
        val f = EditText(c).apply {
            tag = "text"; hint = if (news) "Write an announcement" else "Message"; maxLines = 6
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_AUTO_CORRECT
            filters = arrayOf(android.text.InputFilter.LengthFilter(4000)); setTextColor(Pal.ink); setHintTextColor(Pal.muted)
            background = Ui.rounded(Pal.bg, Ui.dp(c, 22).toFloat(), Pal.line, Ui.dp(c, 1)); setPadding(Ui.dp(c, 16), Ui.dp(c, 11), Ui.dp(c, 16), Ui.dp(c, 11))
        }
        field = f
        val col = Ui.vbox(c)
        val teams = intent.getStringExtra("teams")?.let { JSONArray(it) } ?: JSONArray()
        if (news) col.addView(Spinner(c).apply {
            val names = listOf("To everyone") + (0 until teams.length()).map { "To team " + teams.getString(it) }
            adapter = object : ArrayAdapter<String>(c, android.R.layout.simple_spinner_dropdown_item, names) { override fun getView(p: Int, v: View?, g: ViewGroup) = super.getView(p, v, g).also { (it as? TextView)?.setTextColor(Pal.ink) } }
            team = { selectedItemPosition.takeIf { it > 0 }?.let { teams.getString(it - 1) } ?: "" }
        })
        col.addView(f, Ui.lp())
        bottom.addView(round(R.drawable.ic_smile, Pal.muted, Pal.card, "Emojis") { getSystemService(android.view.inputmethod.InputMethodManager::class.java).hideSoftInputFromWindow(f.windowToken, 0); Emoji.pick(c, true) { e -> f.text.replace(maxOf(0, f.selectionStart), maxOf(0, f.selectionEnd), e) } })
        bottom.addView(col, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        bottom.addView(round(R.drawable.ic_attach, Pal.muted, Pal.card, "Send a photo, video or file") { attach() })
        val on = if (Pal.dark) 0xFF04261C.toInt() else Color.WHITE
        val send = round(R.drawable.ic_mic, on, Pal.primary, "Record a voice message") { if (f.text.isBlank()) record() else sendText() }
        f.addTextChangedListener(object : TextWatcher { override fun afterTextChanged(s: Editable?) { val t = !s.isNullOrBlank(); send.setImageResource(if (t) R.drawable.ic_send else R.drawable.ic_mic); send.contentDescription = if (t) "Send" else "Record a voice message" }; override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, d: Int) {}; override fun onTextChanged(s: CharSequence?, a: Int, b: Int, d: Int) {} })
        bottom.addView(send); bottom.visibility = View.VISIBLE
        intent.getStringExtra("share")?.let { f.setText(it) }
    }

    private var busy = false
    private var nonce = java.util.UUID.randomUUID().toString()
    private var tried = ""
    private fun sendText() {
        val f = field ?: return; val text = f.text.toString().trim()
        if (text.isEmpty() || busy) return
        if (text != tried) { nonce = java.util.UUID.randomUUID().toString(); tried = text } // sending the same text again after an error is not a second message
        busy = true; val to = team(); val re = reply?.getInt("id") ?: 0
        thread {
            try { Api(store).send(id, text, nonce, to, reply = re); runOnUiThread { tried = ""; f.setText(""); quote(null); load() } }
            catch (e: Exception) { runOnUiThread { toast(if (e is ApiException) e.message else "Not sent: no connection. Tap send to try again.") } } finally { busy = false }
        }
    }
    private fun sendMedia(label: String, make: () -> Media.Ready) {
        if (busy) { toast("Wait for the last one to finish."); return }
        busy = true; work.visibility = View.VISIBLE; work.text = "Sending $label…"
        val f = field; val text = f?.text?.toString()?.trim().orEmpty(); val to = team(); val re = reply?.getInt("id") ?: 0
        thread {
            try { val m = Media.send(this, store, make()); Api(store).send(id, text, java.util.UUID.randomUUID().toString(), to, m, re); runOnUiThread { f?.setText(""); quote(null); load() } }
            catch (e: Exception) { runOnUiThread { toast(if (e is ApiException) e.message else "Not sent: no connection. Try again.") } }
            finally { busy = false; runOnUiThread { work.visibility = View.GONE } }
        }
    }

    // ================================================================ camera, gallery, files, voice

    private var camera: File? = null
    private fun attach() {
        AlertDialog.Builder(this).setItems(arrayOf("📷   Take a photo", "🎬   Record a video", "🖼️   Photo or video from this phone", "📎   File")) { _, i ->
            try {
                when (i) {
                    0, 1 -> {
                        val f = File(File(cacheDir, "camera").apply { mkdirs() }, if (i == 0) "Photo-${System.currentTimeMillis()}.jpg" else "Video-${System.currentTimeMillis()}.mp4"); camera = f
                        startActivityForResult(Intent(if (i == 0) MediaStore.ACTION_IMAGE_CAPTURE else MediaStore.ACTION_VIDEO_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, Media.uri(this, f)).putExtra(MediaStore.EXTRA_SIZE_LIMIT, 24L * 1024 * 1024).putExtra(MediaStore.EXTRA_DURATION_LIMIT, 60).putExtra(MediaStore.EXTRA_VIDEO_QUALITY, 0).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION), 11)
                    }
                    else -> startActivityForResult(Intent(Intent.ACTION_GET_CONTENT).setType(if (i == 2) "image/*" else "*/*").apply { if (i == 2) putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("image/*", "video/*")) }.addCategory(Intent.CATEGORY_OPENABLE), 12)
                }
            } catch (_: Exception) { toast("This phone has no app for that.") }
        }.show()
    }
    @Deprecated("Deprecated in Java")
    override fun onActivityResult(q: Int, result: Int, data: Intent?) {
        @Suppress("DEPRECATION") super.onActivityResult(q, result, data)
        if (result != Activity.RESULT_OK) return
        val u: Uri = (if (q == 11) camera?.takeIf { it.length() > 0 }?.let { Media.uri(this, it) } else data?.data) ?: return
        sendMedia(if (q == 11 && camera?.extension == "jpg") "photo" else if (q == 11) "video" else "file") { Media.prepare(this, u, if (q == 11) camera?.name else null).also { if (q == 11) camera?.delete() } }
    }

    private var recorder: MediaRecorder? = null
    private var voice: File? = null
    private var began = 0L
    private val clock = Handler(Looper.getMainLooper())
    private var bar: LinearLayout? = null
    private fun record() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) { requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 5); return }
        val f = File(cacheDir, "Voice-${System.currentTimeMillis()}.m4a")
        try {
            @Suppress("DEPRECATION")
            recorder = (if (Build.VERSION.SDK_INT >= 31) MediaRecorder(this) else MediaRecorder()).apply { setAudioSource(MediaRecorder.AudioSource.MIC); setOutputFormat(MediaRecorder.OutputFormat.MPEG_4); setAudioEncoder(MediaRecorder.AudioEncoder.AAC); setAudioSamplingRate(44100); setAudioEncodingBitRate(48000); setOutputFile(f.path); prepare(); start() }
        } catch (_: Exception) { recorder?.release(); recorder = null; toast("The microphone is busy. End the call and try again."); return }
        voice = f; began = System.currentTimeMillis()
        val c = this; val t = Ui.text(c, "● 0:00", 16f, 0xFFEF5350.toInt(), true)
        val b = Ui.hbox(c).apply {
            setBackgroundColor(Pal.card); setPadding(Ui.dp(c, 16), Ui.dp(c, 8), Ui.dp(c, 8), Ui.dp(c, 8))
            addView(t, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            addView(Ui.text(c, "Cancel", 15f, Pal.muted, true).apply { setPadding(Ui.dp(c, 18), Ui.dp(c, 13), Ui.dp(c, 18), Ui.dp(c, 13)); setOnClickListener { stopRecording(false) } })
            addView(round(R.drawable.ic_send, if (Pal.dark) 0xFF04261C.toInt() else Color.WHITE, Pal.primary, "Send voice message") { stopRecording(true) })
        }
        bar = b; (bottom.parent as LinearLayout).addView(b, Ui.lp()); bottom.visibility = View.GONE
        clock.post(object : Runnable { override fun run() { if (recorder == null) return; val s = ((System.currentTimeMillis() - began) / 1000).toInt(); t.text = "● ${Media.clock(s)}"; if (s >= 600) stopRecording(true) else clock.postDelayed(this, 500) } })
    }
    private fun stopRecording(send: Boolean) {
        val r = recorder ?: return; recorder = null
        val ok = try { r.stop(); true } catch (_: Exception) { false }; r.release()
        bar?.let { (it.parent as? ViewGroup)?.removeView(it) }; bar = null; bottom.visibility = View.VISIBLE
        val f = voice ?: return; val secs = ((System.currentTimeMillis() - began) / 1000).toInt()
        if (send && ok && f.length() > 0) sendMedia("voice message") { Media.Ready(f, f.name, "audio/mp4", secs = maxOf(1, secs)) } else f.delete()
    }
    override fun onRequestPermissionsResult(q: Int, p: Array<out String>, g: IntArray) { super.onRequestPermissionsResult(q, p, g); if (q == 5) { if (g.firstOrNull() == PackageManager.PERMISSION_GRANTED) record() else toast("Allow the microphone to send voice messages.") } }

    companion object {
        fun open(c: Context, id: Int, name: String, with: Int = 0, call: Boolean = false, teams: JSONArray? = null) =
            c.startActivity(Intent(c, ChatActivity::class.java).putExtra("id", id).putExtra("name", name).putExtra("with", with).putExtra("call", call).putExtra("teams", teams?.toString()))
    }
}

/** One photo, full screen: pinch or double-tap to zoom. */
class PhotoActivity : SizedActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Color.BLACK; window.navigationBarColor = Color.BLACK
        val img = ImageView(this).apply { scaleType = ImageView.ScaleType.FIT_CENTER; contentDescription = "Photo" }
        val path = intent.getStringExtra("path") ?: return finish()
        thread { val b = Media.picture(File(path), 1600); runOnUiThread { img.setImageBitmap(b) } }
        val pinch = android.view.ScaleGestureDetector(this, object : android.view.ScaleGestureDetector.SimpleOnScaleGestureListener() { override fun onScale(d: android.view.ScaleGestureDetector): Boolean { val s = (img.scaleX * d.scaleFactor).coerceIn(1f, 5f); img.scaleX = s; img.scaleY = s; if (s == 1f) { img.translationX = 0f; img.translationY = 0f }; return true } })
        val move = android.view.GestureDetector(this, object : android.view.GestureDetector.SimpleOnGestureListener() {
            override fun onScroll(a: android.view.MotionEvent?, b: android.view.MotionEvent, dx: Float, dy: Float): Boolean { if (img.scaleX > 1f) { val mx = img.width * (img.scaleX - 1) / 2; val my = img.height * (img.scaleY - 1) / 2; img.translationX = (img.translationX - dx).coerceIn(-mx, mx); img.translationY = (img.translationY - dy).coerceIn(-my, my) }; return true }
            override fun onDoubleTap(e: android.view.MotionEvent): Boolean { val s = if (img.scaleX > 1f) 1f else 2.5f; img.animate().scaleX(s).scaleY(s).translationX(0f).translationY(0f).setDuration(180).start(); return true }
        })
        val root = object : FrameLayout(this) { override fun onInterceptTouchEvent(e: android.view.MotionEvent) = e.y > Ui.dp(context, 64) }.apply { setBackgroundColor(Color.BLACK); addView(img); setOnTouchListener { v, e -> pinch.onTouchEvent(e); move.onTouchEvent(e); if (e.action == android.view.MotionEvent.ACTION_UP) v.performClick(); true } }
        root.addView(Ui.text(this, "‹", 34f, Color.WHITE).apply { gravity = Gravity.CENTER; contentDescription = "Back"; setOnClickListener { finish() } }, FrameLayout.LayoutParams(Ui.dp(this, 56), Ui.dp(this, 60)))
        setContentView(root)
    }
}
