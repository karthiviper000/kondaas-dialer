package com.kondaas.dialer

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.telephony.TelephonyManager
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.time.Instant

/**
 * When the phone rings, check whether it's a company call (a known customer, or one of the company's
 * Vonage numbers) and show who it is. Personal calls are ignored and never logged.
 */
class IncomingCallReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.getStringExtra(TelephonyManager.EXTRA_STATE) != TelephonyManager.EXTRA_STATE_RINGING) return
        @Suppress("DEPRECATION")
        val number = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER) ?: return
        val store = Store(context)
        if (!store.signedIn) return

        // The office ringing us back for a call we asked for: say who we'll be connected to.
        val pending = store.pendingCallback()
        if (pending != null && Phone.last10(pending) != Phone.last10(number)) {
            store.clearCallback()
            val who = store.customerName(pending) ?: pending
            notify(context, "Answer to call $who", "The customer will see the company number")
            return
        }

        val mate = store.colleagueName(number)
        val name = store.customerName(number) ?: mate
        val companyNumber = store.user.optString("vonage_number")
        val fromCompany = companyNumber.isNotEmpty() && Phone.last10(companyNumber) == Phone.last10(number)
        if (name == null && !fromCompany) return

        val title = if (mate != null) "Colleague calling: $mate" else if (name != null) "Company call: $name" else "Company call"
        notify(context, title, number)
        store.addCall(
            JSONObject()
                .put("customer", number)
                .put("direction", "inbound")
                .put("method", "switch")
                .put("startedAt", Instant.now().toString())
                .put("name", name ?: "")
        )
    }

    private fun notify(context: Context, title: String, text: String) {
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel("calls", "Company calls", NotificationManager.IMPORTANCE_HIGH))
        val n = NotificationCompat.Builder(context, "calls")
            .setSmallIcon(android.R.drawable.sym_call_incoming)
            .setContentTitle(title)
            .setContentText(text)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setTimeoutAfter(60_000)
            .build()
        try {
            nm.notify(1, n)
        } catch (_: SecurityException) {
            // Notifications not allowed; nothing else to do.
        }
    }
}
