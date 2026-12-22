package com.kondaas.dialer

import android.content.Intent
import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import kotlin.concurrent.thread

/** Sign in once (needs the office network or internet); after that calling works offline. */
class LoginActivity : AppCompatActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_login)
        val store = Store(this)
        val server = findViewById<EditText>(R.id.server)
        val username = findViewById<EditText>(R.id.username)
        val password = findViewById<EditText>(R.id.password)
        val error = findViewById<TextView>(R.id.error)
        val button = findViewById<Button>(R.id.signIn)
        server.setText(store.server.ifEmpty { "http://" })

        button.setOnClickListener {
            val url = server.text.toString().trim()
            if (!url.startsWith("http")) {
                error.text = getString(R.string.server_hint)
                return@setOnClickListener
            }
            store.server = url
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
                        error.text = e.message ?: "Could not reach the switch"
                        button.isEnabled = true
                    }
                }
            }
        }
    }
}
