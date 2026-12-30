package com.kondaas.dialer

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.ArrayAdapter
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.concurrent.thread

/** One chat: private, team or announcements. */
class ChatActivity : AppCompatActivity() {
    private lateinit var store: Store
    private var id = 0
    private var with = 0
    private val messages = sortedMapOf<Int, JSONObject>()
    private var seen = 0
    private var more = true
    private var loading = false
    private var built = false
    private lateinit var list: LinearLayout
    private lateinit var scroll: ScrollView
    private lateinit var state: TextView
    private lateinit var older: TextView
    private lateinit var bottom: LinearLayout
    private val onNews: () -> Unit = { load() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(this)
        if (!store.signedIn) { finish(); return }
        Pal.load(store)
        id = intent.getIntExtra("id", 0); with = intent.getIntExtra("with", 0)
        window.statusBarColor = Pal.primaryDark; window.navigationBarColor = Pal.card
        val c = this
        val root = Ui.vbox(c)
        val head = Ui.hbox(c).apply { setBackgroundColor(if (Pal.t.snow) 0x66070C20 else Pal.header); setPadding(Ui.dp(c, 6), Ui.dp(c, 10), Ui.dp(c, 12), Ui.dp(c, 10)) }
        head.addView(Ui.text(c, "‹", 32f, Color.WHITE).apply { gravity = Gravity.CENTER; contentDescription = "Back"; setOnClickListener { finish() } }, LinearLayout.LayoutParams(Ui.dp(c, 48), Ui.dp(c, 48)))
        val title = intent.getStringExtra("name") ?: ""
        head.addView(Ui.vbox(c).apply { addView(Ui.text(c, title, 18f, Color.WHITE, true).apply { maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END }); addView(Ui.text(c, "Kept on the company switch. Admins can read it.", 11f, 0xCCFFFFFF.toInt())) }, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        if (intent.getBooleanExtra("call", false)) head.addView(Ui.icon(c, R.drawable.ic_call, Color.WHITE).apply {
            setPadding(Ui.dp(c, 12), Ui.dp(c, 12), Ui.dp(c, 12), Ui.dp(c, 12)); contentDescription = "Call $title"
            layoutParams = LinearLayout.LayoutParams(Ui.dp(c, 48), Ui.dp(c, 48))
            setOnClickListener { startActivity(Intent(c, MainActivity::class.java).putExtra("callColleague", with).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)); finish() }
        })
        root.addView(head)
        list = Ui.vbox(c).apply { setPadding(Ui.dp(c, 12), Ui.dp(c, 8), Ui.dp(c, 12), Ui.dp(c, 10)) }
        older = Ui.text(c, "Show older messages", 13f, Pal.primary, true).apply { gravity = Gravity.CENTER; setPadding(0, Ui.dp(c, 12), 0, Ui.dp(c, 12)); visibility = View.GONE; setOnClickListener { load(older = true) } }
        state = Ui.text(c, "Loading…", 13f, Pal.muted).apply { gravity = Gravity.CENTER; setPadding(0, Ui.dp(c, 12), 0, Ui.dp(c, 12)) }
        scroll = ScrollView(c).apply { isFillViewport = true; addView(Ui.vbox(c).apply { gravity = Gravity.BOTTOM; addView(older); addView(state); addView(list) }) }
        root.addView(scroll, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        bottom = Ui.hbox(c).apply { setBackgroundColor(Pal.card); setPadding(Ui.dp(c, 12), Ui.dp(c, 8), Ui.dp(c, 8), Ui.dp(c, 8)); visibility = View.GONE }
        root.addView(bottom)
        setContentView(FrameLayout(c).apply { setBackgroundColor(Pal.bg); if (Pal.t.snow) addView(WinterView(c)); addView(root) })
    }
    override fun onResume() { super.onResume(); ChatHub.clearNotice(this); if (store.signedIn) { ChatHub.add(this, onNews); load() } }
    override fun onPause() { super.onPause(); ChatHub.remove(onNews) }

    private fun load(older: Boolean = false) {
        if (loading && older) return
        loading = true
        val before = if (older) messages.keys.firstOrNull() ?: 0 else 0
        thread {
            try {
                val r = Api(store).chat(id, before)
                runOnUiThread { loading = false; show(r, older) }
            } catch (e: Exception) { runOnUiThread { loading = false; state.visibility = View.VISIBLE; state.text = if (e is ApiException) e.message else "No connection. Messages load again when the internet is back." } }
        }
    }

    private fun show(r: JSONObject, older: Boolean) {
        val got = r.getJSONArray("messages"); val before = messages.size
        val top = messages.keys.lastOrNull() ?: 0
        for (i in 0 until got.length()) got.getJSONObject(i).let { messages[it.getInt("id")] = it }
        if (older || before == 0) more = got.length() == 60
        val fresh = messages.size != before || r.optInt("seen") != seen
        seen = r.optInt("seen")
        state.visibility = if (messages.isEmpty()) View.VISIBLE else View.GONE
        if (messages.isEmpty()) state.text = if (r.optString("kind") == "news") "No announcements yet." else "No messages yet. Say hello 👋"
        this.older.visibility = if (more && messages.isNotEmpty()) View.VISIBLE else View.GONE
        if (!built && r.optBoolean("canWrite")) writer(r.optString("kind") == "news")
        built = true
        if (!fresh) return
        val atEnd = scroll.getChildAt(0).height - scroll.scrollY - scroll.height < Ui.dp(this, 80)
        val height = list.height
        draw(r.optString("kind"))
        val mineNew = messages.isNotEmpty() && messages.keys.last() > top && messages.getValue(messages.keys.last()).optBoolean("mine")
        scroll.post { if (older) scroll.scrollTo(0, scroll.scrollY + list.height - height) else if (atEnd || before == 0 || mineNew) scroll.fullScroll(View.FOCUS_DOWN).also { bottom.findViewWithTag<View>("text")?.requestFocus() } }
    }

    private val time = DateTimeFormatter.ofPattern("h:mm a").withZone(ZoneId.systemDefault())
    private val date = DateTimeFormatter.ofPattern("EEE, d MMM").withZone(ZoneId.systemDefault())
    private fun draw(kind: String) {
        val c = this; list.removeAllViews(); var day = ""; var from = ""
        for (m in messages.values) {
            val at = try { Instant.parse(m.optString("at")) } catch (_: Exception) { Instant.now() }
            val d = date.format(at); val mine = m.optBoolean("mine")
            if (d != day) { list.addView(Ui.text(c, d, 12f, Pal.muted).apply { gravity = Gravity.CENTER; setPadding(0, Ui.dp(c, 10), 0, Ui.dp(c, 6)) }, Ui.lp()); day = d; from = "" }
            val inkc = if (mine) (if (Pal.dark) 0xFF04261C.toInt() else Color.WHITE) else Pal.ink
            val box = Ui.vbox(c).apply {
                val big = Ui.dp(c, 18).toFloat(); val small = Ui.dp(c, 5).toFloat()
                background = GradientDrawable().apply { setColor(if (mine) Pal.primary else Pal.card); cornerRadii = if (mine) floatArrayOf(big, big, small, small, big, big, big, big) else floatArrayOf(small, small, big, big, big, big, big, big) }
                setPadding(Ui.dp(c, 13), Ui.dp(c, 8), Ui.dp(c, 13), Ui.dp(c, 7))
            }
            val who = m.optString("from")
            if (!mine && kind != "dm" && who != from) box.addView(Ui.text(c, who, 12f, Pal.accent, true))
            from = if (mine) "" else who
            if (!m.isNull("team")) box.addView(Ui.text(c, "Only team ${m.optString("team")}", 11f, inkc).apply { alpha = .7f })
            box.addView(Ui.text(c, m.optString("text"), 15.5f, inkc).apply { setTextIsSelectable(true); maxWidth = (resources.displayMetrics.widthPixels * .74f).toInt() })
            box.addView(Ui.text(c, time.format(at) + if (mine && kind == "dm" && seen >= m.getInt("id")) " · seen" else "", 10.5f, inkc).apply { alpha = .7f; gravity = Gravity.END }, Ui.lp())
            list.addView(box, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { gravity = if (mine) Gravity.END else Gravity.START; topMargin = Ui.dp(c, 4) })
        }
    }

    private fun writer(news: Boolean) {
        val c = this
        val field = EditText(c).apply {
            tag = "text"; hint = if (news) "Write an announcement" else "Message"; maxLines = 5
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_AUTO_CORRECT
            filters = arrayOf(android.text.InputFilter.LengthFilter(2000)); setTextColor(Pal.ink); setHintTextColor(Pal.muted)
            background = Ui.rounded(Pal.bg, Ui.dp(c, 22).toFloat(), Pal.line, Ui.dp(c, 1)); setPadding(Ui.dp(c, 16), Ui.dp(c, 11), Ui.dp(c, 16), Ui.dp(c, 11))
        }
        val col = Ui.vbox(c)
        val teams = intent.getStringExtra("teams")?.let { JSONArray(it) } ?: JSONArray()
        val pick = if (news) Spinner(c).apply {
            val names = listOf("To everyone") + (0 until teams.length()).map { "To team " + teams.getString(it) }
            adapter = object : ArrayAdapter<String>(c, android.R.layout.simple_spinner_dropdown_item, names) {
                override fun getView(p: Int, v: View?, g: ViewGroup) = super.getView(p, v, g).also { (it as? TextView)?.setTextColor(Pal.ink) }
            }
        } else null
        if (pick != null) col.addView(pick)
        col.addView(field, Ui.lp()); bottom.addView(col, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        val send = Ui.icon(c, R.drawable.ic_send, if (Pal.dark) 0xFF04261C.toInt() else Color.WHITE).apply {
            background = Ui.pressable(Pal.primary, Ui.dp(c, 24).toFloat(), 0x44FFFFFF); contentDescription = "Send"
            setPadding(Ui.dp(c, 13), Ui.dp(c, 12), Ui.dp(c, 11), Ui.dp(c, 12))
        }
        bottom.addView(send, LinearLayout.LayoutParams(Ui.dp(c, 48), Ui.dp(c, 48)).apply { marginStart = Ui.dp(c, 8); gravity = Gravity.BOTTOM })
        bottom.visibility = View.VISIBLE
        var nonce = java.util.UUID.randomUUID().toString(); var tried = ""
        send.setOnClickListener {
            val text = field.text.toString().trim()
            if (text.isEmpty() || !send.isEnabled) return@setOnClickListener
            if (text != tried) { nonce = java.util.UUID.randomUUID().toString(); tried = text } // sending the same text again after an error is not a second message
            send.isEnabled = false; send.alpha = .5f
            val team = pick?.selectedItemPosition?.takeIf { it > 0 }?.let { teams.getString(it - 1) } ?: ""
            thread {
                try {
                    Api(store).send(id, text, nonce, team)
                    runOnUiThread { tried = ""; field.setText(""); load() }
                } catch (e: Exception) {
                    runOnUiThread { android.widget.Toast.makeText(c, if (e is ApiException) e.message else "Not sent: no connection. Tap send to try again.", android.widget.Toast.LENGTH_LONG).show() }
                } finally { runOnUiThread { send.isEnabled = true; send.alpha = 1f } }
            }
        }
    }

    companion object {
        fun open(c: Context, id: Int, name: String, with: Int = 0, call: Boolean = false, teams: JSONArray? = null) =
            c.startActivity(Intent(c, ChatActivity::class.java).putExtra("id", id).putExtra("name", name).putExtra("with", with).putExtra("call", call).putExtra("teams", teams?.toString()))
    }
}
