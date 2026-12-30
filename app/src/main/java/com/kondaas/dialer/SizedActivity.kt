package com.kondaas.dialer

import android.content.Context
import android.content.res.Configuration
import androidx.appcompat.app.AppCompatActivity

/** Every screen follows the size chosen in Settings. */
open class SizedActivity : AppCompatActivity() {
    private var sizeUsed = 1f
    override fun attachBaseContext(base: Context) {
        val want = Store(base).size; sizeUsed = want
        if (want == 1f) { super.attachBaseContext(base); return }
        val now = base.resources.configuration
        // Buttons grow only as far as the dial pad still fits the screen; text grows the rest of the way.
        val all = if (want > 1f) minOf(want, maxOf(1f, now.smallestScreenWidthDp / 340f)) else want
        super.attachBaseContext(base.createConfigurationContext(Configuration(now).apply {
            densityDpi = (now.densityDpi * all).toInt(); fontScale = now.fontScale * want / all
            screenWidthDp = (now.screenWidthDp / all).toInt(); screenHeightDp = (now.screenHeightDp / all).toInt(); smallestScreenWidthDp = (now.smallestScreenWidthDp / all).toInt()
        }))
    }
    override fun onResume() { super.onResume(); if (Store(this).size != sizeUsed) recreate() }
}
