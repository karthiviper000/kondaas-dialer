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

/**
 * First sign-in: the staff member types their own mobile number and the one-time setup code from IT.
 * The switch links that number to the company (Vonage) number IT gave them. The phone then stays signed in.
 * Username and password still work for people who have them.
 */
class LoginActivity : AppCompatActivity() {
    private var byNumber = true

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
        findViewById<Button>(R.id.other).setTextColor(Pal.primary)
        findViewById<TextView>(R.id.title).setTextColor(Pal.ink)
        findViewById<TextView>(R.id.intro).setTextColor(Pal.muted)
        findViewById<TextView>(R.id.error).setTextColor(Pal.muted)
        val store = Store(this)
        val server = findViewById<EditText>(R.id.server)
        val username = findViewById<EditText>(R.id.username)
        val password = findViewById<EditText>(R.id.password)
        val error = findViewById<TextView>(R.id.error)
        val button = findViewById<Button>(R.id.signIn)
        byNumber = savedInstanceState?.getBoolean("byNumber") ?: true
        fun mode() {
            findViewById<TextView>(R.id.title).text = if (byNumber) "Register this phone" else "Sign in"
            findViewById<TextView>(R.id.intro).text =
                if (byNumber) "Enter the number of the SIM in this phone. Customer calls will ring on it." else "Use the username and password from IT."
            username.hint = if (byNumber) "Your mobile number" else "Username"
            username.inputType = if (byNumber) InputType.TYPE_CLASS_PHONE else InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            password.hint = if (byNumber) "Setup code from IT, like 464-123456" else "Password"
            password.inputType = if (byNumber) InputType.TYPE_CLASS_PHONE else InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            button.text = if (byNumber) "Register" else "Sign in"
            findViewById<Button>(R.id.other).text = if (byNumber) "I have a username and password" else "Use my mobile number and setup code"
        }
        mode()
        findViewById<Button>(R.id.other).setOnClickListener {
            byNumber = !byNumber
            username.setText(""); password.setText(""); error.text = ""
            mode(); username.requestFocus()
        }
        password.setOnEditorActionListener { _, _, _ -> button.performClick(); true }
        server.setText(store.server.ifEmpty { Net.KNOWN_SWITCHES.first() })
        // Find the office switch by itself (built-in addresses), so staff don't have to type it.
        error.text = "Looking for the office switch… (searches the Wi-Fi network if needed, a few seconds)"
        thread {
            val found = Net.findServer(this, Net.candidates(store.server))
            runOnUiThread {
                if (isFinishing) return@runOnUiThread
                if (found != null) { server.setText(found); server.visibility = android.view.View.GONE; error.text = "Connected to the office switch." }
                else {
                    server.visibility = android.view.View.VISIBLE
                    error.text = "Can't find the office switch. Join the office Wi-Fi and open the app again, or type the switch address above."
                }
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
            (getSystemService(INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager).hideSoftInputFromWindow(button.windowToken, 0)
            error.setTextColor(Pal.muted)
            val url = server.text.toString().trim()
            if (!url.startsWith("http")) {
                error.text = getString(R.string.server_hint)
                return@setOnClickListener
            }
            store.server = url.trimEnd('/')
            val first = username.text.toString().trim()
            val second = password.text.toString()
            if (!byNumber) { send(store, button, error) { Api(store).login(first, second) }; return@setOnClickListener }
            val mobile = Phone.last10(first)
            if (mobile.length != 10 || mobile[0] !in '6'..'9') { error.text = "Enter your 10-digit mobile number."; username.requestFocus(); return@setOnClickListener }
            if (second.count { it.isDigit() } < 8) { error.text = "Enter the full setup code from IT, like 464-123456."; password.requestFocus(); return@setOnClickListener }
            // A wrong digit here would send customers to a stranger, so ask once more.
            AlertDialog.Builder(this).setTitle("${mobile.take(5)} ${mobile.drop(5)}")
                .setMessage("Is this the number of the SIM in this phone? Customer calls will ring on it.")
                .setPositiveButton("Yes, register") { _, _ -> send(store, button, error) { Api(store).register(mobile, second) } }
                .setNegativeButton("Change it") { _, _ -> username.requestFocus() }
                .show()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean("byNumber", byNumber)
    }

    private fun send(store: Store, button: Button, error: TextView, call: () -> org.json.JSONObject) {
        button.isEnabled = false
        error.text = "Please wait…"
        thread {
            try {
                val json = call()
                store.saveSession(json)
                runOnUiThread {
                    val go = { startActivity(Intent(this, MainActivity::class.java)); finish() }
                    val u = json.getJSONObject("user")
                    val company = Phone.last10(if (u.isNull("vonage_number")) "" else u.optString("vonage_number"))
                    if (!byNumber || company.isEmpty() || isFinishing) go()
                    else AlertDialog.Builder(this).setTitle("You're registered")
                        .setMessage("Your company number is 0${company.take(5)} ${company.drop(5)}. Customers see this number, never your own.")
                        .setPositiveButton("Continue") { _, _ -> go() }.setCancelable(false).show()
                }
            } catch (e: Exception) {
                runOnUiThread {
                    error.setTextColor(if (Pal.dark) 0xFFFF8A8A.toInt() else 0xFFB3261E.toInt())
                    error.text = if (e is ApiException) e.message else "Couldn't reach the office switch. Check the Wi-Fi, or tap Connection check.\n(${e.javaClass.simpleName})"
                    button.isEnabled = true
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
