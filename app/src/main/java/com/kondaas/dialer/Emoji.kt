package com.kondaas.dialer

import android.content.Context
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.ScrollView
import com.google.android.material.bottomsheet.BottomSheetDialog

object Emoji {
    val QUICK = listOf("👍", "❤️", "😂", "😮", "😢", "🙏")
    private val ALL = listOf(
        "Smileys" to "😀 😁 😂 🤣 😊 😇 🙂 😉 😍 🥰 😘 😋 😎 🤩 🤔 🤨 😐 😴 🤤 😌 😔 😢 😭 😤 😡 🤯 😱 😅 😬 🙄 🤗 🤫 🤭 🥳 😷 🤒 🥱 😺",
        "Hands" to "👍 👎 👌 ✌️ 🤞 👋 🙏 👏 🙌 💪 🤝 👉 👈 👆 👇 ✋ 🤙", "Hearts" to "❤️ 🧡 💛 💚 💙 💜 🖤 💔 💯 🔥 ✨ ⭐ 🎉 🎊 🎂 🎁 🏆",
        "Work" to "📞 📱 💻 📎 📌 📅 ⏰ ✅ ❌ ⚠️ ❓ ❗ 🔧 🔩 🔋 🔌 💡 ☀️ 🏠 🏢 🚗 🚚 📦 💰 🧾 📷 📍", "Food" to "☕ 🍵 🍛 🍚 🥘 🍲 🍕 🍔 🍟 🍎 🍌 🥭 🍉 🍰 🍫 🍦 🥤", "Nature" to "🌧️ 🌈 🌙 ❄️ 🌳 🌴 🌻 🌹 🐱 🐶 🐮 🐘 🐒 🐝")
    private val ONLY = Regex("^(?:[\\x{1F000}-\\x{1FAFF}\\x{2600}-\\x{27BF}\\x{2B50}\\x{2B55}\\x{231A}-\\x{23FF}\\x{200D}\\x{FE0F}\\x{1F3FB}-\\x{1F3FF}]){1,8}$")
    /** Only a few emojis and nothing else: shown big. */
    fun only(s: String) = s.isNotEmpty() && ONLY.matches(s)

    /** `many`: stays open so several can be added to a message. */
    fun pick(c: Context, many: Boolean, use: (String) -> Unit) {
        val d = BottomSheetDialog(c)
        val box = Ui.vbox(c).apply { setBackgroundColor(Pal.card); setPadding(Ui.dp(c, 10), Ui.dp(c, 8), Ui.dp(c, 10), Ui.dp(c, 18)) }
        val per = 8
        for ((title, list) in ALL) {
            box.addView(Ui.text(c, title, 12f, Pal.muted).apply { setPadding(Ui.dp(c, 8), Ui.dp(c, 8), 0, Ui.dp(c, 2)) })
            for (row in list.split(" ").chunked(per)) {
                val r = Ui.hbox(c)
                for (e in row) r.addView(Ui.text(c, e, 25f).apply { gravity = Gravity.CENTER; background = Ui.pressable(Pal.card, Ui.dp(c, 10).toFloat(), 0x33888888); setOnClickListener { use(e); if (!many) d.dismiss() } }, LinearLayout.LayoutParams(0, Ui.dp(c, 46), 1f))
                repeat(per - row.size) { r.addView(android.view.View(c), LinearLayout.LayoutParams(0, 1, 1f)) }
                box.addView(r)
            }
        }
        d.setContentView(ScrollView(c).apply { addView(box); layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT) })
        d.window?.setDimAmount(if (many) .15f else .4f)
        d.show()
    }
}
