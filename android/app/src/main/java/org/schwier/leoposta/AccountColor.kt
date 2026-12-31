package org.schwier.leoposta

internal enum class AccountColor(val id: String, val label: String, val rgb: Int) {
    Blue("blue", "Blau", 0x3584e4),
    Green("green", "Grün", 0x2e9e58),
    Orange("orange", "Orange", 0xe66100),
    Purple("purple", "Lila", 0x9141ac),
    Red("red", "Rot", 0xd0303b),
    Teal("teal", "Türkis", 0x1a8f9c),
    Pink("pink", "Rosa", 0xd5588f),
    Brown("brown", "Braun", 0x986a44);

    companion object {
        fun parse(value: Any?): AccountColor? =
            if (value is String) entries.find { it.id == value } else null

        fun resolve(position: Int, chosen: AccountColor?): AccountColor =
            chosen ?: entries[position.coerceAtLeast(0) % entries.size]
    }
}

internal data class AccountAddition(val account: Account, val color: AccountColor? = null)
