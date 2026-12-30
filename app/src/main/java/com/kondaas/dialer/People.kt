package com.kondaas.dialer

import android.app.Activity
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.view.ViewGroup
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import org.json.JSONArray
import org.json.JSONObject
import kotlin.concurrent.thread

/** Dialogs for groups and the status line. */
object People {
    private fun Activity.run(d: AlertDialog, error: TextView, work: () -> Unit, done: () -> Unit) {
        val b = d.getButton(AlertDialog.BUTTON_POSITIVE); b.isEnabled = false
        thread { try { work(); runOnUiThread { d.dismiss(); done() } } catch (e: Exception) { runOnUiThread { b.isEnabled = true; error.visibility = View.VISIBLE; error.text = if (e is ApiException) e.message else "No connection. Try again." } } }
    }
    private fun find(a: Activity, hint: String, change: (String) -> Unit) = EditText(a).apply {
        this.hint = hint; setSingleLine(); addTextChangedListener(object : TextWatcher { override fun afterTextChanged(s: Editable?) = change(s.toString().trim().lowercase()); override fun beforeTextChanged(s: CharSequence?, x: Int, y: Int, z: Int) {}; override fun onTextChanged(s: CharSequence?, x: Int, y: Int, z: Int) {} })
    }
    private fun error(a: Activity) = TextView(a).apply { setTextColor(0xFFB3261E.toInt()); visibility = View.GONE }
    private fun ticks(a: Activity, people: List<JSONObject>, chosen: MutableSet<Int>, box: LinearLayout) {
        val rows = people.map { p -> CheckBox(a).apply { text = p.optString("name") + if (p.isNull("team") || p.optString("team").isEmpty()) "" else "  ·  " + p.optString("team"); minHeight = Ui.dp(a, 46); setOnCheckedChangeListener { _, on -> if (on) chosen += p.getInt("id") else chosen -= p.getInt("id") } } to text(p) }
        box.addView(find(a, "Find people") { q -> rows.forEach { (v, t) -> v.visibility = if (t.contains(q)) View.VISIBLE else View.GONE } })
        box.addView(ScrollView(a).apply { addView(Ui.vbox(a).apply { rows.forEach { addView(it.first) } }) }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, Ui.dp(a, 260)))
    }
    private fun text(p: JSONObject) = (p.optString("name") + " " + p.optString("team")).lowercase()
    private fun all(s: Store) = s.people.let { l -> (0 until l.length()).map { l.getJSONObject(it) } }
    private fun form(a: Activity) = Ui.vbox(a).apply { setPadding(Ui.dp(a, 22), Ui.dp(a, 6), Ui.dp(a, 22), 0) }

    fun newGroup(a: Activity, store: Store, open: (Int, String) -> Unit) {
        val box = form(a); val err = error(a); val ids = mutableSetOf<Int>(); var id = 0
        val name = EditText(a).apply { hint = "Group name"; setSingleLine(); filters = arrayOf(android.text.InputFilter.LengthFilter(50)); inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES }
        box.addView(name); ticks(a, all(store), ids, box); box.addView(err)
        val d = AlertDialog.Builder(a).setTitle("New group").setView(box).setPositiveButton("Invite", null).setNegativeButton("Cancel", null).show()
        d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener { val n = name.text.toString().trim(); a.run(d, err, { id = Api(store).post("/api/app/groups", JSONObject().put("name", n).put("ids", JSONArray(ids))).getInt("id") }) { open(id, n) } }
    }

    fun group(a: Activity, store: Store, id: Int, changed: (gone: Boolean) -> Unit) = thread {
        try {
            val g = Api(store).get("/api/app/groups/$id"); val people = g.getJSONArray("people"); val mine = g.optBoolean("owner")
            a.runOnUiThread {
                val box = form(a); val inIt = mutableSetOf<Int>()
                for (i in 0 until people.length()) {
                    val p = people.getJSONObject(i); inIt += p.getInt("id")
                    val row = Ui.hbox(a); val note = when { p.optBoolean("owner") -> "  ·  runs the group"; p.optString("state") == "invited" -> "  ·  invited"; else -> "" }
                    row.addView(TextView(a).apply { text = p.optString("name") + (if (p.optBoolean("me")) " (you)" else "") + note; textSize = 16f; setTextColor(0xFF1C1B1F.toInt()) }, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)); row.minimumHeight = Ui.dp(a, 44)
                    if (mine && !p.optBoolean("me")) row.addView(TextView(a).apply { text = "Remove"; setTextColor(0xFFB3261E.toInt()); setPadding(Ui.dp(a, 12), Ui.dp(a, 12), 0, Ui.dp(a, 12)); setOnClickListener { thread { try { Api(store).post("/api/app/groups/$id/leave", JSONObject().put("staff_id", p.getInt("id"))); a.runOnUiThread { row.visibility = View.GONE; changed(false) } } catch (_: Exception) { } } } })
                    box.addView(row)
                }
                AlertDialog.Builder(a).setTitle(g.optString("name")).setView(ScrollView(a).apply { addView(box) })
                    .setPositiveButton("Invite people") { _, _ -> more(a, store, id, inIt) { changed(false) } }
                    .setNeutralButton("Leave") { _, _ -> AlertDialog.Builder(a).setMessage("Leave this group? You can only come back with a new invitation.").setPositiveButton("Leave") { _, _ -> thread { try { Api(store).post("/api/app/groups/$id/leave"); a.runOnUiThread { changed(true) } } catch (_: Exception) { } } }.setNegativeButton("Cancel", null).show() }
                    .setNegativeButton("Close", null).show()
            }
        } catch (_: Exception) { }
    }
    private fun more(a: Activity, store: Store, id: Int, inIt: Set<Int>, done: () -> Unit) {
        val box = form(a); val err = error(a); val ids = mutableSetOf<Int>()
        ticks(a, all(store).filter { it.getInt("id") !in inIt }, ids, box); box.addView(err)
        val d = AlertDialog.Builder(a).setTitle("Invite people").setView(box).setPositiveButton("Invite", null).setNegativeButton("Cancel", null).show()
        d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener { a.run(d, err, { Api(store).post("/api/app/groups/$id/invite", JSONObject().put("ids", JSONArray(ids))) }, done) }
    }

    fun about(a: Activity, store: Store, now: String, done: (String) -> Unit) {
        val box = form(a); val err = error(a)
        val field = EditText(a).apply { hint = "Such as On site till 4"; setText(now); setSelection(text.length); setSingleLine(); filters = arrayOf(android.text.InputFilter.LengthFilter(100)) }
        box.addView(field)
        for (s in listOf("🟢 Free to talk", "🤝 In a meeting", "🚗 On the road", "🔧 On site", "🍛 At lunch", "🌴 On leave")) box.addView(TextView(a).apply { text = s; textSize = 16f; setTextColor(0xFF1C1B1F.toInt()); setPadding(Ui.dp(a, 4), Ui.dp(a, 11), 0, Ui.dp(a, 11)); setOnClickListener { field.setText(s); field.setSelection(field.text.length) } })
        box.addView(err)
        val d = AlertDialog.Builder(a).setTitle("Your status").setView(box).setPositiveButton("Save", null).setNegativeButton("Cancel", null).show()
        d.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener { val t = field.text.toString().trim(); a.run(d, err, { Api(store).post("/api/app/about", JSONObject().put("text", t)) }) { done(t) } }
    }
}
