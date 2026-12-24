package com.kondaas.dialer

import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONObject
import java.time.Instant
import kotlin.concurrent.thread

/**
 * Shows each step of a tap-to-call while it happens:
 *  1. request sent to the office switch (over Wi-Fi or data),
 *  2. this phone calls the company number (normal call),
 *  3. the switch moves the call to the customer, who sees the company number.
 */
class CallStatusActivity : AppCompatActivity() {

    private lateinit var store: Store
    private lateinit var customer: String
    private var name = ""
    private val steps = mutableListOf<Pair<TextView, TextView>>() // (dot, label)
    private lateinit var message: TextView
    private lateinit var button: TextView
    private lateinit var pulse: View
    private var dialled = false
    private var pulseAnim: ValueAnimator? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(this)
        customer = intent.getStringExtra("customer") ?: run { finish(); return }
        name = intent.getStringExtra("name").orEmpty()
        setContentView(build())
        startPulse()
        request()
    }

    override fun onResume() {
        super.onResume()
        // Back from the phone's call screen: the call has ended.
        if (dialled) {
            setStep(2, State.DONE)
            stopPulse()
            message.text = "Call finished. It was recorded under the company number."
            button.text = "Back to dialer"
            button.setOnClickListener { finish() }
            Handler(Looper.getMainLooper()).postDelayed({ if (!isFinishing) finish() }, 6000)
        }
    }

    override fun onDestroy() {
        stopPulse()
        super.onDestroy()
    }

    private fun build(): View {
        val c = this
        val company = store.user.optString("vonage_number").takeIf { it.isNotBlank() && it != "null" }?.let { MainActivity.pretty(it) } ?: "the company number"
        val root = Ui.vbox(c).apply {
            setBackgroundColor(Ui.color(c, R.color.k_primary_dark))
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(Ui.dp(c, 28), Ui.dp(c, 64), Ui.dp(c, 28), Ui.dp(c, 32))
        }
        val stack = FrameLayout(c)
        pulse = View(c).apply { background = Ui.circle(0x3322C55E) }
        stack.addView(pulse, FrameLayout.LayoutParams(Ui.dp(c, 150), Ui.dp(c, 150), Gravity.CENTER))
        stack.addView(Ui.avatar(c, name.ifEmpty { customer }, 96).apply {
            textSize = 36f
            layoutParams = FrameLayout.LayoutParams(Ui.dp(c, 96), Ui.dp(c, 96), Gravity.CENTER)
        })
        root.addView(stack, LinearLayout.LayoutParams(Ui.dp(c, 160), Ui.dp(c, 160)))
        root.addView(Ui.text(c, name.ifEmpty { MainActivity.pretty(customer) }, 26f, Color.WHITE, true).apply { gravity = Gravity.CENTER; setPadding(0, Ui.dp(c, 14), 0, 0) })
        if (name.isNotEmpty()) root.addView(Ui.text(c, MainActivity.pretty(customer), 15f, 0xCCFFFFFF.toInt()).apply { gravity = Gravity.CENTER })
        root.addView(Ui.text(c, "Customer will see $company", 13f, 0xFFFCD34D.toInt()).apply { gravity = Gravity.CENTER; setPadding(0, Ui.dp(c, 6), 0, Ui.dp(c, 30)) })

        val card = Ui.vbox(c).apply {
            background = Ui.rounded(0x1FFFFFFF, Ui.dp(c, 16).toFloat())
            setPadding(Ui.dp(c, 18), Ui.dp(c, 16), Ui.dp(c, 18), Ui.dp(c, 16))
        }
        for (label in listOf("Asking the office switch", "Calling the office line ($company)", "Connecting you to the customer")) {
            val row = Ui.hbox(c).apply { setPadding(0, Ui.dp(c, 6), 0, Ui.dp(c, 6)) }
            val dot = Ui.text(c, "", 13f, Color.WHITE, true).apply {
                gravity = Gravity.CENTER
                layoutParams = LinearLayout.LayoutParams(Ui.dp(c, 26), Ui.dp(c, 26))
            }
            val text = Ui.text(c, label, 15f, 0x99FFFFFF.toInt()).apply { setPadding(Ui.dp(c, 12), 0, 0, 0) }
            row.addView(dot); row.addView(text)
            card.addView(row)
            steps += dot to text
        }
        root.addView(card, Ui.lp())
        steps.indices.forEach { setStep(it, State.WAITING) }

        message = Ui.text(c, "", 14f, 0xDDFFFFFF.toInt()).apply { gravity = Gravity.CENTER; setPadding(0, Ui.dp(c, 18), 0, 0) }
        root.addView(message, Ui.lp())
        root.addView(View(c), Ui.lp(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        button = Ui.text(c, "Cancel", 16f, Color.WHITE, true).apply {
            gravity = Gravity.CENTER
            background = Ui.pressable(0x33FFFFFF, Ui.dp(c, 28).toFloat(), 0x44FFFFFF)
            setPadding(0, Ui.dp(c, 16), 0, Ui.dp(c, 16))
            setOnClickListener { finish() }
        }
        root.addView(button, Ui.lp())
        return root
    }

    private enum class State { WAITING, ACTIVE, DONE, FAILED }

    private fun setStep(i: Int, s: State) {
        val (dot, label) = steps[i]
        dot.text = when (s) { State.DONE -> "✓"; State.FAILED -> "!"; else -> "${i + 1}" }
        dot.background = Ui.circle(
            when (s) {
                State.DONE -> 0xFF22C55E.toInt()
                State.ACTIVE -> 0xFFF59E0B.toInt()
                State.FAILED -> 0xFFEF4444.toInt()
                State.WAITING -> 0x33FFFFFF
            }
        )
        label.setTextColor(if (s == State.WAITING) 0x99FFFFFF.toInt() else Color.WHITE)
        if (s == State.ACTIVE) ObjectAnimator.ofFloat(dot, "scaleX", 0.7f, 1f).setDuration(250).start()
    }

    private fun request() {
        if (Dialer.inCall(this)) {
            stopPulse()
            setStep(0, State.FAILED)
            message.text = "You are already on a call. End it first, then tap Call again."
            button.text = "Try again"
            button.setOnClickListener { recreate() }
            return
        }
        setStep(0, State.ACTIVE)
        message.text = "Sending the customer's number to the office…"
        thread {
            try {
                val r = Api(store).callback(customer)
                log()
                runOnUiThread {
                    setStep(0, State.DONE)
                    if (r.optString("mode") == "dialin") dialOffice(r.optString("dial"))
                    else {
                        setStep(1, State.ACTIVE)
                        message.text = "The office will ring your phone in a few seconds. Answer it."
                        button.text = "Close"
                    }
                }
            } catch (e: Exception) {
                runOnUiThread { fail(e) }
            }
        }
    }

    private fun dialOffice(dial: String) {
        setStep(1, State.ACTIVE)
        message.text = "Calling the office line… the switch will connect you to the customer."
        try {
            Dialer.call(this, dial)
            dialled = true
            setStep(1, State.DONE)
            setStep(2, State.ACTIVE)
        } catch (e: Exception) {
            fail(e)
        }
    }

    private fun fail(e: Exception) {
        stopPulse()
        val i = steps.indexOfFirst { it.first.text != "✓" }.coerceAtLeast(0)
        setStep(i, State.FAILED)
        message.text = when (e) {
            is ApiException -> e.message ?: "The office switch refused the call"
            is SecurityException -> "Allow the Phone permission for Kondaas Dialer, then try again."
            else -> "Couldn't reach the office switch. Check Wi-Fi.\n(${e.javaClass.simpleName})"
        }
        button.text = "Try again"
        button.setOnClickListener {
            steps.indices.forEach { setStep(it, State.WAITING) }
            button.text = "Cancel"
            button.setOnClickListener { finish() }
            startPulse()
            request()
        }
    }

    private fun log() {
        store.addCall(
            JSONObject()
                .put("customer", customer)
                .put("direction", "outbound")
                .put("method", "tap")
                .put("startedAt", Instant.now().toString())
                .put("name", name)
        )
    }

    private fun startPulse() {
        pulseAnim?.cancel()
        pulseAnim = ValueAnimator.ofFloat(0.75f, 1.15f).apply {
            duration = 1100
            repeatMode = ValueAnimator.REVERSE
            repeatCount = ValueAnimator.INFINITE
            addUpdateListener { pulse.scaleX = it.animatedValue as Float; pulse.scaleY = it.animatedValue as Float }
            start()
        }
    }

    private fun stopPulse() {
        pulseAnim?.cancel()
        pulseAnim = null
    }
}
