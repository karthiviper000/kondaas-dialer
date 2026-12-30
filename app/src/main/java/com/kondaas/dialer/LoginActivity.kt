package com.kondaas.dialer

import android.content.Intent
import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import kotlin.concurrent.thread

/** Username and password, nothing else. The switch address is built into the app; the phone then stays signed in. */
class LoginActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_login)
        val store = Store(this)
        Pal.load(store)
        window.statusBarColor = Pal.primaryDark
        window.navigationBarColor = Pal.bg
        val header = findViewById<android.view.View>(R.id.loginHeader)
        header.setBackgroundColor(Pal.header)
        (header.parent.parent as android.view.View).setBackgroundColor(Pal.bg)
        val tint = android.content.res.ColorStateList.valueOf(Pal.primary)
        val username = findViewById<EditText>(R.id.username)
        val password = findViewById<EditText>(R.id.password)
        for (f in listOf(username, password)) { f.setTextColor(Pal.ink); f.setHintTextColor(Pal.muted); f.backgroundTintList = tint }
        findViewById<TextView>(R.id.title).setTextColor(Pal.ink)
        val error = findViewById<TextView>(R.id.error).apply { setTextColor(Pal.muted) }
        val button = findViewById<Button>(R.id.signIn).apply { backgroundTintList = tint; if (Pal.dark) setTextColor(0xFF06262A.toInt()) }
        password.setOnEditorActionListener { _, _, _ -> button.performClick(); true }

        fun problem(text: String?) {
            error.setTextColor(if (Pal.dark) 0xFFFF8A8A.toInt() else 0xFFB3261E.toInt())
            error.text = text
            button.isEnabled = true
        }
        button.setOnClickListener {
            (getSystemService(INPUT_METHOD_SERVICE) as android.view.inputmethod.InputMethodManager).hideSoftInputFromWindow(button.windowToken, 0)
            val u = username.text.toString().trim()
            val p = password.text.toString().trim()
            if (u.isEmpty() || p.isEmpty()) { problem("Enter the username and password from IT."); return@setOnClickListener }
            button.isEnabled = false
            error.setTextColor(Pal.muted)
            error.text = "Signing in…"
            thread {
                try {
                    store.saveSession(Api(store).login(u, p))
                    runOnUiThread { startActivity(Intent(this, MainActivity::class.java)); finish() }
                } catch (e: ApiException) {
                    runOnUiThread { problem(e.message) }
                } catch (e: Exception) {
                    runOnUiThread {
                        problem(if (Api.online(this)) "The company switch isn't answering. Try again in a minute, or tell IT.\n(${e.javaClass.simpleName})"
                        else "This phone has no internet. Turn on mobile data or Wi-Fi and try again.")
                    }
                }
            }
        }
    }
}
