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
import androidx.test.platform.app.InstrumentationRegistry

internal class SystemDocuments(private val compose: ComposeTestRule, private val ui: UiAutomation) {
    private val documents = "com.android.documentsui"

    init {
        check(Build.VERSION.SDK_INT == 29)
    }

    private fun awaitNode(find: (AccessibilityNodeInfo) -> AccessibilityNodeInfo?): AccessibilityNodeInfo {
        lateinit var target: AccessibilityNodeInfo
        compose.waitUntil(120_000) {
            val root = activeRoot() ?: return@waitUntil false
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

    private fun activeRoot(): AccessibilityNodeInfo? {
        val root = ui.rootInActiveWindow ?: return null
        if (root.packageName?.toString() == "android" &&
            root.findAccessibilityNodeInfosByViewId("android:id/aerr_wait").any { it.isVisibleToUser }) {
            error("Android reported an unresponsive process during file selection")
        }
        return root
    }

    private fun awaitHandoff() {
        compose.waitUntil(120_000) {
            val owner = activeRoot()?.packageName?.toString()
            owner == "com.android.settings" || owner == "org.schwier.leoposta"
        }
    }

    private fun label(owner: String, key: String): String {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val resources = context.packageManager.getResourcesForApplication(owner)
        return resources.getString(resources.getIdentifier(key, "string", owner))
    }

    private fun openDownloads() {
        val name = label("com.android.providers.downloads", "root_downloads")
        val show = label(documents, "drawer_open")
        fun title(container: AccessibilityNodeInfo) = container.findAccessibilityNodeInfosByText(name).singleOrNull {
            it.packageName?.toString() == documents && it.windowId == container.windowId &&
                it.className?.toString() == "android.widget.TextView" && it.text?.toString() == name &&
                it.isEnabled && it.isVisibleToUser && !it.isEditable && bounds(container).contains(bounds(it))
        }
        fun child(root: AccessibilityNodeInfo, id: String) = root.findAccessibilityNodeInfosByViewId("$documents:id/$id")
            .singleOrNull { it.isVisibleToUser && it.windowId == root.windowId && it.packageName?.toString() == documents }
        fun destination(root: AccessibilityNodeInfo) = child(root, "roots_list")?.let(::title)
            ?.takeIf { it.viewIdResourceName == "android:id/title" }
        fun opened(root: AccessibilityNodeInfo) = child(root, "toolbar")?.let(::title)
        ui.waitForIdle(500, 30_000)
        var drawerVisible = false
        val first = awaitNode { root ->
            val option = destination(root)
            drawerVisible = option != null
            option ?: child(root, "toolbar")?.findAccessibilityNodeInfosByText(show)?.singleOrNull {
                it.isVisibleToUser && it.isClickable && it.isEnabled && it.windowId == root.windowId &&
                    it.contentDescription?.toString() == show && it.className?.toString() == "android.widget.ImageButton"
            }
        }
        if (!drawerVisible) check(first.performAction(AccessibilityNodeInfo.ACTION_CLICK))
        awaitNode(::destination)
        ui.waitForIdle(500, 30_000)
        val selected = awaitNode(::destination)
        val area = bounds(selected)
        val root = requireNotNull(activeRoot())
        check(root.packageName?.toString() == documents && root.windowId == first.windowId)
        val current = requireNotNull(destination(root))
        check(current == selected && bounds(current) == area && !area.isEmpty)
        val list = requireNotNull(child(root, "roots_list"))
        val row = generateSequence(current) { it.parent }.take(12).first { it.parent == list }
        check(row.refresh() && row.parent == list && row.isEnabled && row.isVisibleToUser)
        check(row.packageName?.toString() == documents && row.windowId == root.windowId)
        val visible = requireNotNull(title(row))
        check(visible == current && bounds(visible) == area && bounds(row).contains(area))
        check(row.isClickable && row.actionList.contains(AccessibilityNodeInfo.AccessibilityAction.ACTION_CLICK))
        check(activeRoot() == root && row.performAction(AccessibilityNodeInfo.ACTION_CLICK))
        awaitNode { window ->
            if (window.windowId == root.windowId && destination(window) == null) opened(window) else null
        }
        ui.waitForIdle(500, 30_000)
    }

    fun select(filename: String) {
        require(filename.matches(Regex("""Leoposta-[a-f0-9]{16}(?:\.png|-in\.(?:vcf|ics)|-public-(?:good|later)\.txt)""")))
        val initialFlags = ui.serviceInfo.flags
        try {
            ui.serviceInfo = ui.serviceInfo.apply {
                this.flags = initialFlags or AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS or
                    AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS
            }
            openDownloads()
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
            val root = requireNotNull(activeRoot())
            check(root.packageName?.toString() == documents && root.windowId == item.windowId)
            val current = requireNotNull(title(root, filename))
            check(current == item && bounds(current) == area)
            val active = rowFor(current)
            check(active == row && bounds(active) == rowArea)
            tap(area.exactCenterX(), area.exactCenterY())
            awaitHandoff()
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
        ui.waitForIdle(500, 30_000)
        val input = awaitNode { root -> editor(root, suggested) }
        check(input.text?.toString() == suggested && input.isEditable)
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, filename)
        }
        check(input.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args))
        ui.waitForIdle(500, 30_000)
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
        awaitHandoff()
    }
}
