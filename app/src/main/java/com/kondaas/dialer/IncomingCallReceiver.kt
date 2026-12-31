package com.kondaas.dialer

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.telephony.TelephonyManager
import kotlin.concurrent.thread

/**
 * When a company call rings, shows which customer it is. The phone itself only sees the company number; the switch
 * knows the customer. Personal calls are ignored, never logged, and their numbers never leave the phone.
 */
class IncomingCallReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val c = context.applicationContext
        when (intent.getStringExtra(TelephonyManager.EXTRA_STATE)) {
            TelephonyManager.EXTRA_STATE_IDLE -> { CallCard.ended(c); return }
            TelephonyManager.EXTRA_STATE_OFFHOOK -> { CallCard.answered(c); return }
            TelephonyManager.EXTRA_STATE_RINGING -> { }
            else -> return
        }
        @Suppress("DEPRECATION")
        val number = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER) ?: return
        val store = Store(c)
        if (!store.signedIn) return

        // The office ringing us back for a call we asked for: say who we'll be connected to.
        val pending = store.pendingCallback()
        if (pending != null && Phone.last10(pending) != Phone.last10(number)) {
            store.clearCallback()
            CallCard.notice(c, "Answer to call ${store.customerName(pending) ?: pending}", "The customer will see the company number")
            return
        }

        fun same(line: String) = Phone.last10(line).length == 10 && Phone.last10(line) == Phone.last10(number)
        val mine = same(store.user.optString("vonage_number")); val mate = store.colleagueName(number)
        CallCard.current()?.takeIf { same(it.optString("line")) }?.let { CallCard.show(c, it); return }

        // Not told in time: ask. (The number that rings is not sent.)
        val hold = goAsync()
        thread {
            try {
                var found = false
                for (i in 1..5) {
                    val o = try { Api(store).get("/api/app/incoming").optJSONObject("call") } catch (_: Exception) { null } ?: CallCard.current()
                    if (o != null && same(o.optString("line"))) { CallCard.coming(o); CallCard.show(c, o); found = true; break }
                    if (!mine && mate == null) break // a personal call
                    Thread.sleep(900)
                }
                if (!found && (mine || mate != null)) CallCard.notice(c, if (mine) "Company call" else "Company call: $mate's number", "The customer's number didn't arrive. Check the internet.")
                else if (!found) store.customerName(number)?.let { CallCard.notice(c, "Customer calling: $it", number) }
            } finally { hold.finish() }
        }
    }
}
