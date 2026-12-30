package com.kondaas.dialer

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.view.View
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

/**
 * Winter night: stars, a moon, aurora, snowy hills with pines and falling snow. About 25 frames a second,
 * only while visible. With `cat`, a cat sits on the front hill and waits for a phone call.
 */
class WinterView(context: Context, private val cat: Boolean = false) : View(context) {
    private class Flake(var x: Float, var y: Float, val r: Float, val v: Float, val p: Float)
    private class Star(val x: Float, val y: Float, val r: Float, val p: Float, val s: Float)
    private class Band(val y: Float, val h: Float, val speed: Float, val phase: Float, val strip: Bitmap)

    private val d = resources.displayMetrics.density
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val glow = Paint(Paint.FILTER_BITMAP_FLAG).apply { xfermode = PorterDuffXfermode(PorterDuff.Mode.ADD) }
    private val rnd = java.util.Random(7)
    private var still: Bitmap? = null
    private var sky: Shader? = null
    private var stars = listOf<Star>()
    private var snow = listOf<Flake>()
    private val dst = RectF()
    private var last = 0L
    private var hopAt = 0L
    private val animate = android.provider.Settings.Global.getFloat(context.contentResolver, android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 1f) != 0f

    private fun strip(c: Int) = Bitmap.createBitmap(1, 128, Bitmap.Config.ARGB_8888).also {
        val rgb = c and 0x00FFFFFF
        Canvas(it).drawRect(0f, 0f, 1f, 128f, Paint().apply {
            shader = LinearGradient(0f, 0f, 0f, 128f, intArrayOf(rgb, rgb or 0x55000000, rgb or (0x80 shl 24), rgb), floatArrayOf(0f, .72f, .92f, 1f), Shader.TileMode.CLAMP)
        })
    }
    private val bands = listOf(
        Band(.17f, .24f, .21f, 0f, strip(0xFF7EF0C8.toInt())), Band(.24f, .20f, .16f, 2.1f, strip(0xFF78BEFF.toInt())), Band(.12f, .18f, .26f, 4.2f, strip(0xFFBA96FF.toInt())),
    )

    /** The cat jumps. */
    fun hop() { hopAt = System.currentTimeMillis(); invalidate() }

    // Take only the space the parent gives; never ask for more.
    override fun onMeasure(w: Int, h: Int) = setMeasuredDimension(MeasureSpec.getSize(w), if (MeasureSpec.getMode(h) == MeasureSpec.EXACTLY) MeasureSpec.getSize(h) else 0)

    private fun range(a: Float, b: Float) = a + rnd.nextFloat() * (b - a)
    private fun hill(q: Float, y: Float, amp: Float, f: Float, p: Float) = height * y + sin(q / d * f + p) * amp * d + sin(q / d * f * 2.3f + p) * amp * .4f * d

    override fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) {
        if (w == 0 || h == 0) return
        sky = LinearGradient(0f, 0f, 0f, h.toFloat(), intArrayOf(0xFF050817.toInt(), 0xFF0B1740.toInt(), 0xFF1B3566.toInt()), floatArrayOf(0f, .6f, 1f), Shader.TileMode.CLAMP)
        stars = List(90) { Star(range(0f, w.toFloat()), range(0f, h * .7f), range(.5f, 1.4f) * d, range(0f, 6.3f), range(.6f, 2f)) }
        snow = List(60) { Flake(range(0f, w.toFloat()), range(0f, h.toFloat()), range(.8f, 2.6f) * d, range(14f, 46f) * d, range(0f, 6.3f)) }
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val c = Canvas(b); val p = Paint(Paint.ANTI_ALIAS_FLAG)
        val mx = w * (if (cat) .8f else .16f); val my = h * (if (cat) .36f else .70f); val r = 26 * d
        p.shader = RadialGradient(mx, my, r * 5, intArrayOf(0x55FFF6D6, 0x00FFF6D6), null, Shader.TileMode.CLAMP); c.drawCircle(mx, my, r * 5, p); p.shader = null
        p.color = 0xFFFDF6DC.toInt(); c.drawCircle(mx, my, r, p); p.color = 0xFFE6DCB8.toInt()
        for ((x, y, k) in listOf(Triple(-.35f, -.25f, .2f), Triple(.3f, .1f, .26f), Triple(-.1f, .45f, .15f), Triple(.15f, -.5f, .11f))) c.drawCircle(mx + x * r, my + y * r, k * r, p)
        land(c, p, 0xFF16264F.toInt()) { hill(it, .82f, 14f, .011f, 1f) }
        var q = 8 * d; while (q < w) { pine(c, p, q, hill(q, .82f, 14f, .011f, 1f) + 3 * d, range(22f, 48f) * d, 0xFF101C3E.toInt()); q += range(16f, 44f) * d }
        land(c, p, 0xFF2A4078.toInt()) { front(it) }
        q = 14 * d; while (q < w) { if (!cat || abs(q - w / 2f) > 96 * d) pine(c, p, q, front(q) + 5 * d, range(46f, 84f) * d, 0xFF0B1531.toInt()); q += range(44f, 100f) * d }
        still = b
    }
    private fun front(q: Float) = hill(q, .90f, 9f, .013f, 3f)
    private fun land(c: Canvas, p: Paint, color: Int, y: (Float) -> Float) {
        val path = Path().apply { moveTo(0f, height.toFloat()) }
        var q = 0f; while (q <= width + 8 * d) { path.lineTo(q, y(q)); q += 4 * d }
        path.lineTo(width + 8 * d, height.toFloat()); path.close(); p.color = color; c.drawPath(path, p)
    }
    private fun pine(c: Canvas, p: Paint, x: Float, y: Float, s: Float, color: Int) {
        p.color = color
        for (i in 0..2) c.drawPath(Path().apply { moveTo(x, y - s * (1 - i * .24f)); lineTo(x - s * (.17f + i * .07f), y - s * (.52f - i * .24f)); lineTo(x + s * (.17f + i * .07f), y - s * (.52f - i * .24f)); close() }, p)
    }

    override fun onDraw(canvas: Canvas) {
        val w = width.toFloat(); val h = height.toFloat(); val ms = System.currentTimeMillis()
        val t = (android.os.SystemClock.uptimeMillis() % 100_000_000L) / 1000f
        val dt = if (last == 0L) 0f else ((ms - last) / 1000f).coerceIn(0f, .1f); last = ms
        paint.shader = sky; canvas.drawRect(0f, 0f, w, h, paint); paint.shader = null
        paint.color = Color.WHITE
        for (s in stars) { paint.alpha = (90 + 150 * abs(sin(t * s.s + s.p))).toInt(); canvas.drawCircle(s.x, s.y, s.r, paint) }
        val step = 5 * d
        for (b in bands) {
            var q = 0f
            while (q < w) {
                val a = q / w * 5 + b.phase
                val y = sin(a + t * b.speed) * .05f + sin(a * 2.7f - t * b.speed * 1.7f) * .02f
                val hh = h * b.h * (.8f + .25f * sin(a * 1.9f + t * b.speed * 2))
                glow.alpha = ((.42f + .3f * sin(a * 3.1f + t * b.speed * 3) + .18f * sin(q / d * .16f + t * 1.1f)).coerceIn(0f, 1f) * 255).toInt()
                val bottom = h * (b.y + y + .2f)
                dst.set(q, bottom - hh, q + step, bottom); canvas.drawBitmap(b.strip, null, dst, glow); q += step
            }
        }
        still?.let { canvas.drawBitmap(it, 0f, 0f, null) }
        if (cat) drawCat(canvas, w / 2, front(w / 2) + 3 * d, t, ms)
        paint.color = Color.WHITE
        for (f in snow) {
            f.y += f.v * dt; if (f.y > h + 4 * d) { f.y = -4 * d; f.x = rnd.nextFloat() * w }
            paint.alpha = (90 + 50 * f.r / d).toInt().coerceAtMost(230); canvas.drawCircle(f.x + sin(t * .8f + f.p) * 12 * d, f.y, f.r, paint)
        }
        paint.alpha = 255
        if (animate && isShown) postInvalidateDelayed(38)
    }

    private val fur = 0xFFF2A65A.toInt(); private val pale = 0xFFFFE3C2.toInt(); private val ink = 0xFF1D2230.toInt()
    private fun drawCat(c: Canvas, x: Float, ground: Float, t: Float, ms: Long) {
        val k = 1.75f * d
        val hop = ((ms - hopAt) / 620f).let { if (it in 0f..1f) sin(it * PI.toFloat()) * 34f else 0f }
        val p = paint; p.style = Paint.Style.FILL
        p.color = 0x44000000; c.drawOval(x - 30 * k, ground - 4 * k, x + 30 * k, ground + 4 * k, p)
        c.save(); c.translate(x, ground - hop * k); c.scale(k, k)
        // tail, body, scarf, head
        p.style = Paint.Style.STROKE; p.strokeCap = Paint.Cap.ROUND; p.strokeWidth = 7f; p.color = fur
        val sway = sin(t * 2.2f) * 9
        c.drawPath(Path().apply { moveTo(16f, -8f); cubicTo(40f, -6f, 30f + sway, -30f, 38f + sway, -40f) }, p)
        p.style = Paint.Style.FILL
        val breath = sin(t * 2f) * .8f
        c.drawOval(-20f - breath, -40f, 20f + breath, 0f, p); p.color = pale; c.drawOval(-10f, -30f, 10f, -3f, p)
        p.color = fur; c.drawOval(-17f, -7f, -3f, 1f, p); c.drawOval(3f, -7f, 17f, 1f, p)
        val tilt = sin(t * .9f) * 5
        c.save(); c.rotate(tilt, 0f, -44f)
        for (s in listOf(-1f, 1f)) {
            p.color = fur; c.drawPath(Path().apply { moveTo(s * 19f, -58f); lineTo(s * 17f, -80f); lineTo(s * 4f, -69f); close() }, p)
            p.color = pale; c.drawPath(Path().apply { moveTo(s * 16f, -63f); lineTo(s * 15f, -74f); lineTo(s * 8f, -68f); close() }, p)
        }
        p.color = fur; c.drawCircle(0f, -54f, 20f, p)
        p.color = pale; c.drawOval(-9f, -52f, 9f, -39f, p)
        val blink = (t % 3.7f) < .14f
        p.color = ink
        if (blink) { p.style = Paint.Style.STROKE; p.strokeWidth = 1.6f; c.drawLine(-11f, -57f, -5f, -57f, p); c.drawLine(5f, -57f, 11f, -57f, p); p.style = Paint.Style.FILL }
        else { val look = sin(t * .5f) * 1.2f; for (s in listOf(-8f, 8f)) { p.color = ink; c.drawOval(s - 3.4f, -61.5f, s + 3.4f, -52.5f, p); p.color = Color.WHITE; c.drawCircle(s + 1.2f + look, -58.5f, 1.4f, p) } }
        p.color = 0xFFE27D7D.toInt(); c.drawPath(Path().apply { moveTo(-2.4f, -50f); lineTo(2.4f, -50f); lineTo(0f, -47.4f); close() }, p)
        p.style = Paint.Style.STROKE; p.strokeWidth = 1.2f; p.color = ink
        c.drawPath(Path().apply { moveTo(-4f, -44.5f); quadTo(-2f, -43f, 0f, -47f); quadTo(2f, -43f, 4f, -44.5f) }, p)
        p.strokeWidth = .8f; for (s in listOf(-1f, 1f)) { c.drawLine(s * 11, -48f, s * 24, -50f, p); c.drawLine(s * 11, -45.5f, s * 24, -45f, p) }
        // knitted hat
        p.style = Paint.Style.FILL; p.color = 0xFF3FB6A0.toInt(); c.drawPath(Path().apply { moveTo(-13f, -69f); quadTo(0f, -98f, 13f, -69f); close() }, p)
        p.color = Color.WHITE; c.drawRoundRect(-15f, -72f, 15f, -66f, 3f, 3f, p); c.drawCircle(0f, -85f, 4f, p)
        c.restore()
        p.color = 0xFFD94F5C.toInt(); c.drawRoundRect(-16f, -39f, 16f, -32f, 4f, 4f, p); c.drawRoundRect(5f, -36f, 12f, -18f + sin(t * 2.2f), 3f, 3f, p)
        // the phone that doesn't ring: a "no signal" screen that blinks
        c.save(); c.rotate(-14f, -20f, -18f); p.color = ink; c.drawRoundRect(-27f, -29f, -13f, -5f, 2.5f, 2.5f, p)
        p.color = if ((t % 1.6f) < .8f) 0xFF7EF0C8.toInt() else 0xFF2D6B5E.toInt(); c.drawRoundRect(-25.5f, -27f, -14.5f, -8f, 1f, 1f, p)
        p.color = fur; c.drawCircle(-14f, -15f, 4.6f, p); c.restore()
        c.restore()
    }
}
