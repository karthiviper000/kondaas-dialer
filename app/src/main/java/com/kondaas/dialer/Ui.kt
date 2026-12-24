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
