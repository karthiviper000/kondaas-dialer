package com.kondaas.dialer

import android.Manifest
import android.app.AppOpsManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Process
import android.telecom.TelecomManager
import androidx.core.content.ContextCompat

/**
 * Android places a call straight away only if the app holds CALL_PHONE *and* its "call phone" app-op
 * is allowed. If either is missing, Android quietly opens the phone's dialer instead.
 * This checks both, and places calls the same way v2.2 did.
 */
object CallGate {
    fun permissionGranted(c: Context) =
        ContextCompat.checkSelfPermission(c, Manifest.permission.CALL_PHONE) == PackageManager.PERMISSION_GRANTED

    /** "allowed", "ignored", "denied", "default", "foreground" or "unknown". */
    fun appOp(c: Context): String = try {
        val ops = c.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        @Suppress("DEPRECATION")
        val mode = if (Build.VERSION.SDK_INT >= 29) ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_CALL_PHONE, Process.myUid(), c.packageName)
        else ops.checkOpNoThrow(AppOpsManager.OPSTR_CALL_PHONE, Process.myUid(), c.packageName)
        when (mode) {
            AppOpsManager.MODE_ALLOWED -> "allowed"
            AppOpsManager.MODE_IGNORED -> "ignored"
            AppOpsManager.MODE_ERRORED -> "denied"
            AppOpsManager.MODE_DEFAULT -> "default"
            4 -> "foreground"
            else -> "mode $mode"
        }
    } catch (e: Exception) { "unknown" }

    /** True when Android will place the call directly (not open the dialer). */
    fun canCallDirectly(c: Context) = permissionGranted(c) && appOp(c).let { it == "allowed" || it == "foreground" || it == "unknown" || it == "default" }

    /** Office numbers in +91 form, as v2.2 dialled them. */
    fun e164(n: String): String {
        val d = n.filter { it.isDigit() }
        return when {
            n.trim().startsWith("+") -> "+$d"
            d.length == 11 && d.startsWith("0") -> "+91" + d.substring(1)
            d.length == 10 -> "+91$d"
            d.length == 12 && d.startsWith("91") -> "+$d"
            else -> n
        }
    }

    /** method: 1 = ACTION_CALL (v2.2 way), 2 = TelecomManager.placeCall */
    fun call(c: Context, number: String, method: Int = 1) {
        val n = e164(number)
        if (method == 2) {
            val tm = c.getSystemService(Context.TELECOM_SERVICE) as TelecomManager
            tm.placeCall(Uri.fromParts("tel", n, null), Bundle())
        } else {
            c.startActivity(Intent(Intent.ACTION_CALL, Uri.parse("tel:" + Uri.encode(n))).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    fun report(c: Context): String {
        val tm = c.getSystemService(Context.TELECOM_SERVICE) as TelecomManager?
        return buildString {
            appendLine("Phone permission (CALL_PHONE): ${if (permissionGranted(c)) "granted" else "NOT granted"}")
            appendLine("\"Make phone calls\" app-op: ${appOp(c)}")
            appendLine("Calls go straight through: ${if (canCallDirectly(c)) "yes" else "NO – Android will open the dialer"}")
            appendLine("Default phone app: ${tm?.defaultDialerPackage ?: "?"}")
            appendLine("Android ${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT}), ${Build.MANUFACTURER} ${Build.MODEL}")
        }
    }
}
