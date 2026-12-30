package com.kondaas.dialer

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat

/** Small helpers for building the screens in code (keeps the layouts in one place). */
object Ui {
    fun dp(c: Context, v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), c.resources.displayMetrics).toInt()

    fun color(c: Context, id: Int) = ContextCompat.getColor(c, id)

    fun rounded(fill: Int, radiusPx: Float, stroke: Int? = null, strokePx: Int = 0) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = radiusPx
        if (stroke != null) setStroke(strokePx, stroke)
    }

    fun circle(fill: Int) = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(fill) }

    /** Background with a touch ripple. */
    fun pressable(fill: Int, radiusPx: Float, ripple: Int = 0x22000000) =
        RippleDrawable(ColorStateList.valueOf(ripple), rounded(fill, radiusPx), rounded(Color.BLACK, radiusPx))

    fun text(c: Context, s: CharSequence = "", sizeSp: Float = 15f, color: Int = color(c, R.color.k_ink), bold: Boolean = false) =
        TextView(c).apply {
            text = s
            textSize = sizeSp
            setTextColor(color)
            if (bold) typeface = Typeface.DEFAULT_BOLD
        }

    fun icon(c: Context, res: Int, tint: Int, sizeDp: Int = 24) = ImageView(c).apply {
        setImageResource(res)
        imageTintList = ColorStateList.valueOf(tint)
        layoutParams = LinearLayout.LayoutParams(dp(c, sizeDp), dp(c, sizeDp))
    }

    fun vbox(c: Context) = LinearLayout(c).apply { orientation = LinearLayout.VERTICAL }
    fun hbox(c: Context) = LinearLayout(c).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }

    fun lp(w: Int = ViewGroup.LayoutParams.MATCH_PARENT, h: Int = ViewGroup.LayoutParams.WRAP_CONTENT, weight: Float = 0f) =
        LinearLayout.LayoutParams(w, h, weight)

    /** Coloured circle with the first letter of a name. */
    fun avatar(c: Context, name: String, sizeDp: Int = 42): TextView {
        val palette = intArrayOf(0xFF0F766E.toInt(), 0xFF2563EB.toInt(), 0xFF9333EA.toInt(), 0xFFEA580C.toInt(), 0xFF0891B2.toInt(), 0xFF65A30D.toInt())
        val letter = name.trim().firstOrNull { it.isLetterOrDigit() }?.uppercaseChar()?.toString() ?: "#"
        return text(c, letter, 17f, Color.WHITE, true).apply {
            gravity = Gravity.CENTER
            background = circle(palette[Math.abs(name.hashCode()) % palette.size])
            layoutParams = LinearLayout.LayoutParams(dp(c, sizeDp), dp(c, sizeDp))
        }
    }

    fun fadeIn(v: View, delayMs: Long = 0) {
        v.alpha = 0f
        v.translationY = dp(v.context, 8).toFloat()
        v.animate().alpha(1f).translationY(0f).setStartDelay(delayMs).setDuration(220).start()
    }
}

/** The chosen look. Every screen reads its colours from here. */
object Pal {
    data class Theme(
        val key: String, val label: String,
        val primary: Int, val primaryDark: Int, val accent: Int, val call: Int,
        val bg: Int, val card: Int, val ink: Int, val muted: Int, val line: Int, val keyBg: Int,
        /** Night sky with snow behind the screen. */
        val snow: Boolean = false,
        /** Header colour; 0 = same as primary. */
        val header: Int = 0,
    )

    val THEMES = listOf(
        // Same look as the office dashboard: dark teal panels with a bright cyan accent.
        Theme("midnight", "Midnight (matches the dashboard)", 0xFF27C4CF.toInt(), 0xFF1B343C.toInt(), 0xFFFF7A3D.toInt(), 0xFF22B573.toInt(),
            0xFF12141D.toInt(), 0xFF1E2129.toInt(), 0xFFEEF4F6.toInt(), 0xFF98A4B0.toInt(), 0xFF323844.toInt(), 0xFF252932.toInt(),
            header = 0xFF1B343C.toInt()),
        Theme("kondaas", "Kondaas green", 0xFF0F766E.toInt(), 0xFF115E59.toInt(), 0xFFF59E0B.toInt(), 0xFF16A34A.toInt(),
            0xFFF4F7F6.toInt(), 0xFFFFFFFF.toInt(), 0xFF0F172A.toInt(), 0xFF64748B.toInt(), 0xFFE2E8F0.toInt(), 0xFFFFFFFF.toInt()),
        Theme("red", "Kondaas red", 0xFFC62828.toInt(), 0xFF8E1B1B.toInt(), 0xFFF59E0B.toInt(), 0xFF16A34A.toInt(),
            0xFFFBF5F5.toInt(), 0xFFFFFFFF.toInt(), 0xFF1F1212.toInt(), 0xFF7A6363.toInt(), 0xFFF0DEDE.toInt(), 0xFFFFFFFF.toInt()),
        Theme("dark", "Dark", 0xFF14B8A6.toInt(), 0xFF0B1220.toInt(), 0xFFFBBF24.toInt(), 0xFF22C55E.toInt(),
            0xFF0F172A.toInt(), 0xFF1E293B.toInt(), 0xFFF1F5F9.toInt(), 0xFF94A3B8.toInt(), 0xFF334155.toInt(), 0xFF1E293B.toInt()),
        Theme("winter", "Winter night", 0xFF7EF0C8.toInt(), 0xFF070C20.toInt(), 0xFFFFE7A3.toInt(), 0xFF22B573.toInt(),
            0xFF0A1330.toInt(), 0xFF141F45.toInt(), 0xFFF0F5FF.toInt(), 0xFFA9B6D8.toInt(), 0xFF2A3866.toInt(), 0xFF1A2752.toInt(),
            snow = true, header = 0xFF0A1330.toInt()),
    )

    var t: Theme = THEMES[0]
        private set

    fun load(store: Store) {
        val k = if (store.theme == "christmas") "winter" else store.theme // Christmas became Winter night
        t = THEMES.firstOrNull { it.key == k } ?: THEMES[0]
    }

    val primary get() = t.primary
    val header get() = if (t.header != 0) t.header else t.primary
    val dark get() = t.key == "midnight" || t.key == "dark" || t.key == "winter"
    val primaryDark get() = t.primaryDark
    val accent get() = t.accent
    val call get() = t.call
    val bg get() = t.bg
    val card get() = t.card
    val ink get() = t.ink
    val muted get() = t.muted
    val line get() = t.line
    val keyBg get() = t.keyBg
}
