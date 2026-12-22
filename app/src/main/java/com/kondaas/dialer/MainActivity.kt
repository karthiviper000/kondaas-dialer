package com.kondaas.dialer

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.Menu
import android.view.MenuItem
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.ListView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import kotlin.concurrent.thread

class MainActivity : AppCompatActivity() {

    private lateinit var store: Store
    private lateinit var number: EditText
    private lateinit var list: ListView
    private lateinit var mode: TextView
    private var shown: List<Pair<String, String>> = emptyList() // (name, phone)
    private val statuses = listOf("available", "busy", "on_leave", "offline")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(this)
        if (!store.signedIn) {
            startActivity(Intent(this, LoginActivity::class.java))
            finish()
            return
        }
        setContentView(R.layout.activity_main)
        number = findViewById(R.id.number)
        list = findViewById(R.id.list)
        mode = findViewById(R.id.mode)
        findViewById<TextView>(R.id.who).text =
            "${store.user.optString("name")} · ${store.user.optString("vonage_number").ifEmpty { "no Vonage number set" }}"

        val status = findViewById<Spinner>(R.id.status)
        status.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_dropdown_item, listOf("Available", "Busy", "On leave", "Offline"))
        status.setSelection(statuses.indexOf(store.user.optString("status", "available")).coerceAtLeast(0), false)
        status.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(p: AdapterView<*>?, v: android.view.View?, pos: Int, id: Long) = setStatus(statuses[pos])
            override fun onNothingSelected(p: AdapterView<*>?) {}
        }

        findViewById<Button>(R.id.call).setOnClickListener { call(number.text.toString()) }
        number.addTextChangedListener(object : TextWatcher {
            override fun afterTextChanged(s: Editable?) = refreshList()
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
        })
        list.setOnItemClickListener { _, _, pos, _ ->
            val (name, phone) = shown[pos]
            AlertDialog.Builder(this).setTitle(name.ifEmpty { phone }).setMessage(phone)
                .setPositiveButton("Call") { _, _ -> call(phone) }
                .setNegativeButton("Cancel", null).show()
        }
        askPermissions()
    }

    override fun onResume() {
        super.onResume()
        if (!::store.isInitialized || !store.signedIn) return
        refresh()
    }

    /** Show what's cached, then fetch fresh data and send the call log when the switch is reachable. */
    private fun refresh() {
        showMode()
        refreshList()
        if (Api.online(this)) thread {
            try {
                val b = Api(store).bootstrap()
                store.saveSession(b.put("token", store.token))
                Api(store).flushLog()
                runOnUiThread { showMode(); refreshList() }
            } catch (e: ApiException) {
                if (e.status == 401) runOnUiThread { signOut() }
            } catch (_: Exception) { /* office switch not reachable from here; keep working offline */ }
        }
    }

    private fun showMode() {
        val cfg = store.config
        val access = cfg.optString("dialThroughNumber").takeIf { it.isNotBlank() && it != "null" }
        val sms = cfg.optString("smsTriggerNumber").takeIf { it.isNotBlank() && it != "null" }
        mode.text = when {
            access != null -> getString(R.string.mode_dial_through)
            Api.online(this) -> getString(R.string.mode_callback)
            sms != null -> getString(R.string.mode_sms)
            else -> getString(R.string.mode_none)
        }
    }

    private fun refreshList() {
        val q = number.text.toString().trim().lowercase()
        val qDigits = q.filter { it.isDigit() }
        val result = mutableListOf<Pair<String, String>>()
        if (q.isEmpty()) {
            val r = store.recent
            for (i in 0 until r.length()) {
                val c = r.getJSONObject(i)
                val arrow = if (c.optString("direction") == "inbound") "↙" else "↗"
                result += Pair("$arrow ${c.optString("name").ifEmpty { c.optString("customer") }}", c.optString("customer"))
            }
        } else {
            val cs = store.customers
            for (i in 0 until cs.length()) {
                val c = cs.getJSONObject(i)
                val name = c.optString("name")
                val phone = c.optString("phone")
                if (name.lowercase().contains(q) || (qDigits.length >= 3 && phone.contains(qDigits))) result += Pair(name, phone)
                if (result.size >= 100) break
            }
        }
        shown = result
        list.adapter = object : ArrayAdapter<Pair<String, String>>(this, android.R.layout.simple_list_item_2, android.R.id.text1, result) {
            override fun getView(position: Int, convertView: android.view.View?, parent: android.view.ViewGroup): android.view.View {
                val v = super.getView(position, convertView, parent)
                v.findViewById<TextView>(android.R.id.text1).text = result[position].first.ifEmpty { result[position].second }
                v.findViewById<TextView>(android.R.id.text2).text = result[position].second
                return v
            }
        }
    }

    private fun call(raw: String) {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CALL_PHONE) != PackageManager.PERMISSION_GRANTED) {
            askPermissions()
            Toast.makeText(this, R.string.need_call_permission, Toast.LENGTH_LONG).show()
            return
        }
        thread {
            val r = CallPlacer(this, store).place(raw)
            runOnUiThread {
                when (r) {
                    is CallPlacer.Result.Dialling -> Unit // the call screen is already open
                    is CallPlacer.Result.WillRing -> Toast.makeText(this, getString(R.string.will_ring, r.via), Toast.LENGTH_LONG).show()
                    is CallPlacer.Result.Failed -> AlertDialog.Builder(this).setTitle(R.string.call_failed).setMessage(r.reason).setPositiveButton("OK", null).show()
                }
                number.setText("")
                refreshList()
            }
        }
    }

    private fun setStatus(s: String) {
        if (s == store.user.optString("status")) return
        thread {
            try {
                Api(store).setStatus(s)
                store.user = store.user.put("status", s)
                runOnUiThread { Toast.makeText(this, "Status: $s", Toast.LENGTH_SHORT).show() }
            } catch (e: Exception) {
                runOnUiThread { Toast.makeText(this, getString(R.string.status_offline), Toast.LENGTH_LONG).show() }
            }
        }
    }

    private fun askPermissions() {
        val wanted = mutableListOf(
            Manifest.permission.CALL_PHONE,
            Manifest.permission.READ_PHONE_STATE,
            Manifest.permission.READ_CALL_LOG,
            Manifest.permission.SEND_SMS,
        )
        if (Build.VERSION.SDK_INT >= 33) wanted += Manifest.permission.POST_NOTIFICATIONS
        val missing = wanted.filter { ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty()) requestPermissions(missing.toTypedArray(), 1)
    }

    private fun signOut() {
        store.signOut()
        startActivity(Intent(this, LoginActivity::class.java))
        finish()
    }

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menu.add(0, 1, 0, "Refresh")
        menu.add(0, 2, 1, "Sign out")
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        when (item.itemId) {
            1 -> refresh()
            2 -> AlertDialog.Builder(this).setMessage(R.string.sign_out_confirm)
                .setPositiveButton("Sign out") { _, _ -> signOut() }.setNegativeButton("Cancel", null).show()
        }
        return true
    }
}
