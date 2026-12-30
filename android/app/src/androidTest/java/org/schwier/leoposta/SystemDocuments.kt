package org.schwier.leoposta

import android.app.UiAutomation
import android.os.Build
import android.os.Bundle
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
        val item = awaitNode { root ->
            val label = unique(root, filename) ?: return@awaitNode null
            generateSequence(label) { it.parent }.take(16).takeWhile {
                it.windowId == root.windowId && it.packageName?.toString() == documents
            }.firstOrNull { it.isClickable && it.isEnabled && it.isVisibleToUser }
        }
        check(item.performAction(AccessibilityNodeInfo.ACTION_CLICK))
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
