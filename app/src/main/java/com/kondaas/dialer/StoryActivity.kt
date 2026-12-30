package com.kondaas.dialer

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import android.widget.VideoView
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import kotlin.concurrent.thread

/** Stories: a photo, a video or a write-up that everyone at Kondaas can see for one day. Shows them, or makes a new one. */
class StoryActivity : AppCompatActivity() {
    private lateinit var store: Store
    private val ui = Handler(Looper.getMainLooper())
    private val backs = intArrayOf(0xFF1F6F78.toInt(), 0xFF7A3E9D.toInt(), 0xFFB5483A.toInt(), 0xFF2F5FB3.toInt(), 0xFF3B7D3A.toInt(), 0xFFA8741A.toInt(), 0xFF8C2F5C.toInt(), 0xFF2B2F4A.toInt())
    private fun toast(s: String?) = Toast.makeText(this, s ?: "Something went wrong", Toast.LENGTH_LONG).show()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(this); Pal.load(store)
        if (!store.signedIn) { finish(); return }
        window.statusBarColor = Color.BLACK; window.navigationBarColor = Color.BLACK
        camera = savedInstanceState?.getString("camera")?.let { File(it) }
        if (intent.hasExtra("stories")) { all = JSONArray(intent.getStringExtra("stories")); g = intent.getIntExtra("at", 0); first(); show() } else compose()
    }
    override fun onSaveInstanceState(o: Bundle) { super.onSaveInstanceState(o); o.putString("camera", camera?.path) }
    override fun onDestroy() { ui.removeCallbacksAndMessages(null); super.onDestroy() }
    private fun big(s: String, size: Float = 24f) = Ui.text(this, s, size, Color.WHITE).apply { gravity = Gravity.CENTER; setLineSpacing(0f, 1.15f); setPadding(Ui.dp(context, 26), Ui.dp(context, 20), Ui.dp(context, 26), Ui.dp(context, 20)) }
    private fun chip(s: String, go: () -> Unit) = Ui.text(this, s, 15f, Color.WHITE, true).apply { gravity = Gravity.CENTER; background = Ui.pressable(0x55000000, Ui.dp(context, 22).toFloat(), 0x44FFFFFF); setPadding(Ui.dp(context, 18), Ui.dp(context, 12), Ui.dp(context, 18), Ui.dp(context, 12)); setOnClickListener { go() } }

    // ================================================================ looking
    private var all = JSONArray(); private var g = 0; private var i = 0
    private fun items() = all.getJSONObject(g).getJSONArray("items")
    private fun first() { val l = items(); i = (0 until l.length()).firstOrNull { !l.getJSONObject(it).optBoolean("seen") } ?: 0 }
    private fun step(d: Int) {
        i += d
        if (i < 0) { if (g > 0) { g--; i = 0 } else i = 0 } else if (i >= items().length()) { if (g + 1 >= all.length()) { finish(); return }; g++; first() }
        show()
    }
    private fun show() {
        ui.removeCallbacksAndMessages(null)
        val c = this; val o = all.getJSONObject(g); val x = items().getJSONObject(i); val mine = o.optBoolean("mine"); val m = x.optJSONObject("media"); val text = x.optString("text"); val now = x.getInt("id")
        if (!mine && !x.optBoolean("seen")) { x.put("seen", true); thread { try { Api(store).post("/api/app/stories/$now/seen") } catch (_: Exception) { } } }
        val page = FrameLayout(c).apply { setBackgroundColor(if (m != null) Color.BLACK else backs[x.optInt("bg").coerceIn(0, 7)]) }
        val place = FrameLayout(c); page.addView(place)
        // left third: back, the rest: next
        val touch = Ui.hbox(c); touch.addView(View(c).apply { contentDescription = "Previous story"; setOnClickListener { step(-1) } }, Ui.lp(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f)); touch.addView(View(c).apply { contentDescription = "Next story"; setOnClickListener { step(1) } }, Ui.lp(0, ViewGroup.LayoutParams.MATCH_PARENT, 2f)); page.addView(touch)
        if (m == null) place.addView(ScrollView(c).apply { isFillViewport = true; addView(big(text, if (text.length > 260) 18f else 25f).apply { setPadding(paddingLeft, Ui.dp(c, 90), paddingRight, Ui.dp(c, 90)) }) })
        else {
            val img = ImageView(c).apply { scaleType = ImageView.ScaleType.FIT_CENTER; setImageBitmap(Media.thumb(m)) }; place.addView(img)
            if (text.isNotEmpty()) page.addView(big(text, 17f).apply { setBackgroundColor(0x88000000.toInt()) }, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM).apply { bottomMargin = Ui.dp(c, if (mine) 84 else 24) })
            thread {
                try {
                    val f = Media.fetch(c, store, m); val b = if (m.optString("kind") == "image") Media.picture(f, 1600) else null
                    runOnUiThread { if (!isDestroyed && all.getJSONObject(g).getJSONArray("items").getJSONObject(i).getInt("id") == now) { if (b != null) img.setImageBitmap(b) else place.addView(VideoView(c).apply { setVideoURI(Uri.fromFile(f)); setOnPreparedListener { start() }; setOnCompletionListener { step(1) } }, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER)) } }
                } catch (e: Exception) { runOnUiThread { toast(if (e is ApiException) e.message else "No connection.") } }
            }
        }
        val top = Ui.vbox(c).apply { setPadding(Ui.dp(c, 12), Ui.dp(c, 12), Ui.dp(c, 4), 0) }
        top.addView(Ui.hbox(c).apply { for (k in 0 until items().length()) addView(View(c).apply { background = Ui.rounded(if (k <= i) Color.WHITE else 0x55FFFFFF, Ui.dp(c, 2).toFloat()) }, LinearLayout.LayoutParams(0, Ui.dp(c, 3), 1f).apply { marginEnd = Ui.dp(c, 4) }) })
        top.addView(Ui.hbox(c).apply { addView(Ui.avatar(c, o.optString("name"), 36)); addView(Ui.vbox(c).apply { setPadding(Ui.dp(c, 10), 0, 0, 0); addView(Ui.text(c, if (mine) "Your story" else o.optString("name"), 15f, Color.WHITE, true)); addView(Ui.text(c, MainActivity.ago(x.optString("at")), 12f, 0xCCFFFFFF.toInt())) }, Ui.lp(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)); addView(Ui.text(c, "✕", 22f, Color.WHITE).apply { gravity = Gravity.CENTER; contentDescription = "Close"; setOnClickListener { finish() } }, LinearLayout.LayoutParams(Ui.dp(c, 52), Ui.dp(c, 52))) })
        page.addView(top, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        if (mine) page.addView(Ui.hbox(c).apply {
            gravity = Gravity.CENTER; val v = x.optJSONArray("viewers") ?: JSONArray()
            addView(chip("Seen by ${v.length()}") { ui.removeCallbacksAndMessages(null); AlertDialog.Builder(c).setTitle("Seen by").setMessage((0 until v.length()).joinToString("\n") { v.getString(it) }.ifEmpty { "Nobody yet" }).setPositiveButton("Close", null).show() })
            addView(View(c), LinearLayout.LayoutParams(Ui.dp(c, 10), 1))
            addView(chip("Delete") { ui.removeCallbacksAndMessages(null); AlertDialog.Builder(c).setMessage("Delete this story?").setPositiveButton("Delete") { _, _ -> thread { try { Api(store).delete("/api/app/stories/$now"); runOnUiThread { finish() } } catch (e: Exception) { runOnUiThread { toast(e.message) } } } }.setNegativeButton("Cancel", null).show() })
        }, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply { bottomMargin = Ui.dp(c, 22) })
        setContentView(page)
        if (!mine && m?.optString("kind") != "video") ui.postDelayed({ step(1) }, 6000L + text.length * 40L)
    }

    // ================================================================ making one
    private var bg = 0; private var picked: Uri? = null; private var camera: File? = null
    private lateinit var preview: ImageView; private lateinit var page: FrameLayout; private lateinit var words: EditText; private lateinit var share: TextView
    private fun compose() {
        val c = this
        page = FrameLayout(c).apply { setBackgroundColor(backs[0]) }
        preview = ImageView(c).apply { scaleType = ImageView.ScaleType.FIT_CENTER; visibility = View.GONE }; page.addView(preview)
        val col = Ui.vbox(c)
        col.addView(Ui.hbox(c).apply { addView(Ui.text(c, "✕", 22f, Color.WHITE).apply { gravity = Gravity.CENTER; contentDescription = "Close"; setOnClickListener { finish() } }, LinearLayout.LayoutParams(Ui.dp(c, 56), Ui.dp(c, 56))); addView(Ui.text(c, "Everyone at Kondaas sees it for 24 hours", 13f, 0xDDFFFFFF.toInt())) })
        words = EditText(c).apply { hint = "Write something"; setHintTextColor(0xAAFFFFFF.toInt()); setTextColor(Color.WHITE); textSize = 24f; gravity = Gravity.CENTER; background = null; filters = arrayOf(android.text.InputFilter.LengthFilter(1500)); inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES; setPadding(Ui.dp(c, 24), 0, Ui.dp(c, 24), 0) }
        col.addView(words, Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        val dots = Ui.hbox(c).apply { gravity = Gravity.CENTER }
        backs.forEachIndexed { k, color -> dots.addView(View(c).apply { background = Ui.circle(color).apply { setStroke(Ui.dp(c, 2), Color.WHITE) }; contentDescription = "Colour ${k + 1}"; setOnClickListener { bg = k; page.setBackgroundColor(backs[k]) } }, LinearLayout.LayoutParams(Ui.dp(c, 30), Ui.dp(c, 30)).apply { setMargins(Ui.dp(c, 5), Ui.dp(c, 8), Ui.dp(c, 5), Ui.dp(c, 8)) }) }
        col.addView(dots)
        share = Ui.text(c, "Share", 16f, 0xFF16213F.toInt(), true).apply { gravity = Gravity.CENTER; background = Ui.pressable(Color.WHITE, Ui.dp(c, 24).toFloat()); setPadding(Ui.dp(c, 26), Ui.dp(c, 13), Ui.dp(c, 26), Ui.dp(c, 13)); setOnClickListener { post() } }
        col.addView(Ui.hbox(c).apply {
            setPadding(Ui.dp(c, 14), 0, Ui.dp(c, 14), Ui.dp(c, 16))
            addView(chip("📷 Camera") { try { val f = File(File(cacheDir, "camera").apply { mkdirs() }, "Story-${System.currentTimeMillis()}.jpg"); camera = f; startActivityForResult(Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, Media.uri(c, f)).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION), 1) } catch (_: Exception) { toast("This phone has no camera app.") } })
            addView(View(c), LinearLayout.LayoutParams(Ui.dp(c, 8), 1))
            addView(chip("🖼️ Gallery") { startActivityForResult(Intent(Intent.ACTION_GET_CONTENT).setType("image/*").putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("image/*", "video/*")).addCategory(Intent.CATEGORY_OPENABLE), 2) })
            addView(View(c), Ui.lp(0, 1, 1f)); addView(share)
        })
        page.addView(col); setContentView(page)
    }
    @Deprecated("Deprecated in Java")
    override fun onActivityResult(q: Int, result: Int, data: Intent?) {
        @Suppress("DEPRECATION") super.onActivityResult(q, result, data)
        if (result != Activity.RESULT_OK || !::preview.isInitialized) return
        val u = (if (q == 1) camera?.takeIf { it.length() > 0 }?.let { Media.uri(this, it) } else data?.data) ?: return
        picked = u; page.setBackgroundColor(Color.BLACK); preview.visibility = View.VISIBLE
        words.gravity = Gravity.CENTER_HORIZONTAL or Gravity.BOTTOM; words.textSize = 18f; words.hint = "Add a caption"
        thread { try { val r = Media.prepare(this, u, if (q == 1) camera?.name else null); val b = if (r.mime.startsWith("image/")) Media.picture(r.file) else Media.thumb(JSONObject().put("id", u.toString()).put("thumb", r.thumb)); runOnUiThread { ready = r; preview.setImageBitmap(b) } } catch (e: Exception) { runOnUiThread { picked = null; preview.visibility = View.GONE; toast(e.message) } } }
    }
    private var ready: Media.Ready? = null
    private fun post() {
        val t = words.text.toString().trim(); val r = ready
        if (picked != null && r == null) { toast("The photo is still getting ready."); return }
        if (t.isEmpty() && r == null) { toast("Write something or add a photo."); return }
        share.isEnabled = false; share.text = "Sharing…"
        thread { try { val m = r?.let { Media.send(this, store, it) }; Api(store).post("/api/app/stories", JSONObject().put("text", t).put("bg", bg).put("media", m)); runOnUiThread { finish() } } catch (e: Exception) { runOnUiThread { share.isEnabled = true; share.text = "Share"; toast(if (e is ApiException) e.message else "Not shared: no connection.") } } }
    }
}
