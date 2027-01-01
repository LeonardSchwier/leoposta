package org.schwier.leoposta

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.ComposeTestRule

// The count is available before the background filter publishes its rows.
// A scroll range of zero can just mean that there are only header items.
internal fun ComposeTestRule.davRow(
    matcher: SemanticsMatcher, timeoutMillis: Long = 180_000
): SemanticsNodeInteraction {
    val column = hasScrollToIndexAction()
    val list = onNode(column)
    val inList = matcher and hasAnyAncestor(column)
    list.performScrollToIndex(0)
    waitUntil(timeoutMillis) {
        if (onAllNodes(inList).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()) {
            true
        } else {
            val viewport = list.fetchSemanticsNode()
            val range = viewport.config[SemanticsProperties.VerticalScrollAxisRange]
            if (range.value() < range.maxValue()) {
                list.performSemanticsAction(SemanticsActions.ScrollBy) { scroll ->
                    scroll(0f, viewport.boundsInRoot.height * 0.75f)
                }
            }
            false
        }
    }
    val node = onNode(inList)
    if (!node.isDisplayed()) node.performScrollTo()
    return node.assertIsDisplayed()
}
