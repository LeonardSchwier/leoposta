package org.schwier.leoposta

import android.accessibilityservice.AccessibilityServiceInfo
import android.app.UiAutomation
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.ui.test.junit4.ComposeTestRule

internal class SystemDocuments(private val compose: ComposeTestRule, private val ui: UiAutomation) {
    private val documents = "com.android.documentsui"

    init {
        check(Build.VERSION.SDK_INT == 29)
    }

    private fun awaitNode(find: (AccessibilityNodeInfo) -> AccessibilityNodeInfo?): AccessibilityNodeInfo {
        lateinit var target: AccessibilityNodeInfo
        compose.waitUntil(120_000) {
            val root = ui.rootInActiveWindow ?: return@waitUntil false
            if (root.packageName?.toString() != documents) return@waitUntil false
            target = find(root) ?: return@waitUntil false
            true
        }
        check(target.refresh() && target.packageName?.toString() == documents && target.isVisibleToUser && target.isEnabled)
        return target
    }

    private fun unique(root: AccessibilityNodeInfo, text: String): AccessibilityNodeInfo? {
        val matches = root.findAccessibilityNodeInfosByText(text).filter {
            it.isVisibleToUser && it.packageName?.toString() == documents &&
                (it.text?.toString() == text || it.contentDescription?.toString() == text)
        }
        check(matches.size <= 1)
        return matches.singleOrNull()
    }

    fun select(filename: String) {
        require(filename.matches(Regex("""Leoposta-[a-f0-9]{16}(?:\.png|-in\.(?:vcf|ics))""")))
        val initialFlags = ui.serviceInfo.flags
        try {
            ui.serviceInfo = ui.serviceInfo.apply {
                this.flags = initialFlags or AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS or
                    AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS
            }
            var listed = false
            awaitNode { root ->
                val option = if (listed) null else root.findAccessibilityNodeInfosByViewId("$documents:id/sub_menu_list")
                    .singleOrNull { it.packageName?.toString() == documents && it.windowId == root.windowId &&
                        it.isEnabled && it.isVisibleToUser && it.isClickable && it.className?.toString() == "android.widget.TextView" }
                if (option != null) {
                    listed = option.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                    if (listed) ui.waitForIdle(500, 30_000)
                    null
                } else title(root, filename)
            }
            ui.waitForIdle(500, 30_000)
            val item = awaitNode { title(it, filename) }
            val area = bounds(item)
            val row = rowFor(item)
            val rowArea = bounds(row)
            ui.waitForIdle(300, 30_000)
            val root = requireNotNull(ui.rootInActiveWindow)
            check(root.packageName?.toString() == documents && root.windowId == item.windowId)
            val current = requireNotNull(title(root, filename))
            check(current == item && bounds(current) == area)
            val active = rowFor(current)
            check(active == row && bounds(active) == rowArea)
            tap(area.exactCenterX(), area.exactCenterY())
            compose.waitUntil(120_000) {
                val owner = ui.rootInActiveWindow?.packageName?.toString()
                owner == "com.android.settings" || owner == "org.schwier.leoposta"
            }
        } finally {
            ui.serviceInfo = ui.serviceInfo.apply { this.flags = initialFlags }
        }
    }

    private fun bounds(node: AccessibilityNodeInfo) = Rect().also { node.getBoundsInScreen(it) }

    private fun rowFor(label: AccessibilityNodeInfo) = generateSequence(label) { it.parent }.take(16).first {
        it.viewIdResourceName == "$documents:id/item_root" && it.packageName?.toString() == documents &&
            it.windowId == label.windowId && it.isVisibleToUser && it.isEnabled
    }

    private fun title(root: AccessibilityNodeInfo, filename: String): AccessibilityNodeInfo? {
        val label = unique(root, filename) ?: return null
        if (label.viewIdResourceName != "android:id/title" || label.text?.toString() != filename ||
            label.className?.toString() != "android.widget.TextView" || label.isEditable) return null
        val rect = bounds(label)
        if (rect.isEmpty || !bounds(root).contains(rect)) return null
        val path = generateSequence(label) { it.parent }.take(16).takeWhile {
            it.windowId == root.windowId && it.packageName?.toString() == documents &&
                it.isEnabled && it.isVisibleToUser && bounds(it).contains(rect)
        }
        val row = path.firstOrNull { it.viewIdResourceName == "$documents:id/item_root" } ?: return null
        if (row.parent?.viewIdResourceName != "$documents:id/dir_list" ||
            path.none { it.viewIdResourceName == "$documents:id/dir_list" }) return null
        return label
    }

    private fun tap(x: Float, y: Float) {
        val start = SystemClock.uptimeMillis()
        for (action in intArrayOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(start, start, action, x, y, 0)
            try {
                event.source = InputDevice.SOURCE_TOUCHSCREEN
                check(ui.injectInputEvent(event, action == MotionEvent.ACTION_UP))
            } finally {
                event.recycle()
            }
        }
    }

    private fun editor(root: AccessibilityNodeInfo, expected: String): AccessibilityNodeInfo? {
        val field = unique(root, expected) ?: return null
        return field.takeIf {
            it.className?.toString() == "android.widget.EditText" && it.text?.toString() == expected &&
                it.isEditable && it.isEnabled
        }
    }

    fun create(suggested: String, filename: String) {
        require(suggested == "Kontakte.vcf" || suggested == "Kalender.ics")
        require(filename.matches(Regex("""Leoposta-[a-f0-9]{16}-out\.(vcf|ics)""")))
        require(filename.substringAfterLast('.') == suggested.substringAfterLast('.'))
        val input = awaitNode { root -> editor(root, suggested) }
        check(input.text?.toString() == suggested && input.isEditable)
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, filename)
        }
        check(input.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args))
        val save = awaitNode { root ->
            if (root.windowId != input.windowId || editor(root, filename) == null) return@awaitNode null
            val buttons = listOf("Save", "Speichern").flatMap { root.findAccessibilityNodeInfosByText(it) }
                .filter {
                    it.packageName?.toString() == documents && it.className?.toString() == "android.widget.Button" &&
                        it.isVisibleToUser && it.text?.toString()?.lowercase() in listOf("save", "speichern")
                }
            check(buttons.size <= 1)
            buttons.singleOrNull()?.takeIf { it.isEnabled && it.isClickable }
        }
        check(save.performAction(AccessibilityNodeInfo.ACTION_CLICK))
    }
}
