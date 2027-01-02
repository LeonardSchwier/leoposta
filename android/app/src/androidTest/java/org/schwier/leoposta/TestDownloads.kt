package org.schwier.leoposta

import android.content.ContentResolver
import android.content.ContentValues
import android.net.Uri
import android.provider.MediaStore
import android.provider.OpenableColumns

internal fun verifyName(resolver: ContentResolver, uri: Uri, name: String) {
    requireNotNull(resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)).use { cursor ->
        check(cursor.count == 1 && cursor.moveToFirst() && cursor.getString(0) == name)
    }
}

internal fun insertSource(resolver: ContentResolver, name: String, mime: String, bytes: ByteArray): Uri {
    val source = requireNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, name)
        put(MediaStore.MediaColumns.MIME_TYPE, mime)
        put(MediaStore.MediaColumns.IS_PENDING, 1)
    }))
    try {
        requireNotNull(resolver.openOutputStream(source, "wt")).use { it.write(bytes) }
        check(resolver.update(source, ContentValues().apply {
            put(MediaStore.MediaColumns.IS_PENDING, 0)
        }, null, null) == 1)
        verifyName(resolver, source, name)
        return source
    } catch (e: Exception) {
        resolver.delete(source, null, null)
        throw e
    }
}
