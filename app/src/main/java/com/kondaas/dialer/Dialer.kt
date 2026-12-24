package com.kondaas.dialer

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.telecom.TelecomManager
import androidx.core.content.ContextCompat

/** Places a normal phone call straight away (no dialer keypad), the same way on every phone maker. */
object Dialer {
    fun call(context: Context, number: String) {
        val uri = Uri.fromParts("tel", number.filter { it.isDigit() || it == '+' }, null)
        val tm = context.getSystemService(Context.TELECOM_SERVICE) as TelecomManager?
        val allowed = ContextCompat.checkSelfPermission(context, Manifest.permission.CALL_PHONE) == PackageManager.PERMISSION_GRANTED
        if (!allowed) throw SecurityException("CALL_PHONE not granted")
        if (tm != null) {
            try {
                // Official "place this call now" API: goes straight to the call, unlike some phones' handling of ACTION_CALL.
                tm.placeCall(uri, Bundle())
                return
            } catch (_: Exception) {
                // fall back below
            }
        }
        context.startActivity(Intent(Intent.ACTION_CALL, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    /** True while the phone already has a call going (a new call would only open the keypad). */
    fun inCall(context: Context): Boolean = try {
        val tm = context.getSystemService(Context.TELECOM_SERVICE) as TelecomManager?
        ContextCompat.checkSelfPermission(context, Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED && tm?.isInCall == true
    } catch (_: Exception) {
        false
    }
}
