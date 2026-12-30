package org.schwier.leoposta

internal fun canDispatch(due: Long, now: Long, uncertain: Boolean) =
    due > 0 && now >= due && !uncertain
