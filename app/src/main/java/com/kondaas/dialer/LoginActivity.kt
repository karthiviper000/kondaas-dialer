package com.kondaas.dialer

import android.content.Intent
import android.os.Bundle
import android.text.InputType
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import kotlin.concurrent.thread

/** Sign in once (needs the office network or internet); after that calling works offline. */
class LoginActivity : AppCompatActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_login)
        Pal.load(Store(this))
        window.statusBarColor = Pal.primaryDark
        findViewById<android.view.View>(R.id.loginHeader).setBackgroundColor(Pal.header)
        window.navigationBarColor = Pal.bg
        (findViewById<android.view.View>(R.id.loginHeader).parent.parent as android.view.View).setBackgroundColor(Pal.bg)
        val tint = android.content.res.ColorStateList.valueOf(Pal.primary)
        for (id in listOf(R.id.server, R.id.username, R.id.password)) findViewById<EditText>(id).apply {
            setTextColor(Pal.ink); setHintTextColor(Pal.muted); backgroundTintList = tint
        }
        findViewById<Button>(R.id.signIn).apply { backgroundTintList = tint; if (Pal.dark) setTextColor(0xFF06262A.toInt()) }
        findViewById<Button>(R.id.offline).setTextColor(Pal.primary)
        findViewById<TextView>(R.id.error).setTextColor(Pal.muted)
        val store = Store(this)
        val server = findViewById<EditText>(R.id.server)
        val username = findViewById<EditText>(R.id.username)
        val password = findViewById<EditText>(R.id.password)
        val error = findViewById<TextView>(R.id.error)
        val button = findViewById<Button>(R.id.signIn)
        server.setText(store.server.ifEmpty { Net.KNOWN_SWITCHES.first() })
        // Find the office switch by itself (built-in addresses), so staff don't have to type it.
        error.text = "Looking for the office switch… (searches the Wi-Fi network if needed, a few seconds)"
        thread {
            val found = Net.findServer(this, Net.candidates(store.server))
            runOnUiThread {
                if (found != null) { server.setText(found); error.text = "Office switch found: $found" }
                else error.text = "Office switch not found on this Wi-Fi (searched the whole network). Check the PC is on and the firewall allows it, or type its address."
            }
        }

        // Version 2: calls are requested from the office switch; the old phone-line-only setup is gone.
        // The old "set up without internet" button now runs the connection check.
        findViewById<Button>(R.id.offline).apply {
            text = "Connection check"
            setOnClickListener {
                val url = server.text.toString().trim()
                AlertDialog.Builder(this@LoginActivity).setTitle("Connection check")
                    .setItems(arrayOf("Test this address", "App network settings")) { _, w ->
                        if (w == 0) connectionCheck(this@LoginActivity, url) else openAppSettings(this@LoginActivity)
                    }.show()
            }
        }
        store.offlineMode = false

        button.setOnClickListener {
            val url = server.text.toString().trim()
            if (!url.startsWith("http")) {
                error.text = getString(R.string.server_hint)
                return@setOnClickListener
            }
            store.server = url.trimEnd('/')
            button.isEnabled = false
            error.text = ""
            thread {
                try {
                    val json = Api(store).login(username.text.toString().trim(), password.text.toString())
                    store.saveSession(json)
                    runOnUiThread {
                        startActivity(Intent(this, MainActivity::class.java))
                        finish()
                    }
                } catch (e: Exception) {
                    runOnUiThread {
                        error.text = (e.message ?: "Could not reach the switch") + "\n(${e.javaClass.simpleName}) Tap Connection check for details."
                        button.isEnabled = true
                    }
                }
            }
        }
    }

    /** Staff phone with no internet: only the office dial-through number is needed. */
    private fun offlineSetup(store: Store) {
        fun field(hint: String, value: String, phone: Boolean) = EditText(this).apply {
            this.hint = hint
            setText(value)
            inputType = if (phone) InputType.TYPE_CLASS_PHONE else InputType.TYPE_CLASS_TEXT
        }
        val cfg = store.config
        val name = field("Your name", store.user.optString("name"), false)
        val dial = field("Office dial-through number", cfg.optString("dialThroughNumber").takeIf { it != "null" } ?: "", true)
        val pin = field("PIN (only if Airtel gave you one)", store.pin, true)
        val pattern = field("Tone pattern (leave empty unless told)", cfg.optString("dialThroughTemplate").takeIf { it != "null" } ?: "", false)
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 16, 48, 0)
            addView(name); addView(dial); addView(pin); addView(pattern)
        }
        AlertDialog.Builder(this)
            .setTitle(R.string.offline_title)
            .setMessage(R.string.offline_message)
            .setView(box)
            .setPositiveButton("Save") { _, _ ->
                if (dial.text.isBlank()) {
                    findViewById<TextView>(R.id.error).text = getString(R.string.offline_need_number)
                    return@setPositiveButton
                }
                store.saveOfficeNumbers(name.text.toString(), Phone.clean(dial.text.toString()), pin.text.toString(), pattern.text.toString())
                startActivity(Intent(this, MainActivity::class.java))
                finish()
            }
            .setNegativeButton("Cancel", null)
            .show()
    }
}
