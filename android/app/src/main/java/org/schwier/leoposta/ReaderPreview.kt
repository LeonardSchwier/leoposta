package org.schwier.leoposta

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.pdf.PdfRenderer
import android.os.Handler
import android.os.HandlerThread
import android.os.ParcelFileDescriptor
import android.os.ProxyFileDescriptorCallback
import android.os.storage.StorageManager
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private class RenderedPage(val bitmap: Bitmap, val count: Int)

private fun renderImage(bytes: ByteArray): RenderedPage {
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    options.inSampleSize = requireNotNull(readerSample(options.outWidth, options.outHeight))
    options.inJustDecodeBounds = false
    return RenderedPage(requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)), 1)
}

private fun renderPage(context: Context, bytes: ByteArray, index: Int): RenderedPage {
    val service = requireNotNull(context.getSystemService(StorageManager::class.java))
    val worker = HandlerThread("ReaderPdf").apply { start() }
    try {
        val proxy = object : ProxyFileDescriptorCallback() {
            override fun onGetSize() = bytes.size.toLong()
            override fun onRead(offset: Long, size: Int, data: ByteArray): Int {
                if (offset !in 0L until bytes.size.toLong()) return 0
                val count = minOf(bytes.size - offset.toInt(), data.size, size)
                bytes.copyInto(data, 0, offset.toInt(), offset.toInt() + count)
                return count
            }
            override fun onRelease() = Unit
        }
        val descriptor = service.openProxyFileDescriptor(ParcelFileDescriptor.MODE_READ_ONLY, proxy, Handler(worker.looper))
        val renderer = try {
            PdfRenderer(descriptor)
        } catch (e: Exception) {
            descriptor.close()
            throw e
        }
        return renderer.use {
            check(it.pageCount in 1..500 && index in 0 until it.pageCount)
            val count = it.pageCount
            it.openPage(index).use { page ->
                val width = page.width
                val height = page.height
                require(width in 1..16384 && height in 1..16384)
                val ratio = 1400f / maxOf(width, height)
                val image = Bitmap.createBitmap(maxOf(1, (width * ratio).toInt()),
                    maxOf(1, (height * ratio).toInt()), Bitmap.Config.ARGB_8888)
                image.eraseColor(android.graphics.Color.WHITE)
                page.render(image, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                RenderedPage(image, count)
            }
        }
    } finally {
        worker.quitSafely()
    }
}

@Composable
internal fun ReaderAttachmentPreview(file: Upload?) {
    if (file == null) return
    val format = remember(file) { readerFormat(file.bytes) } ?: return
    var visible by remember(file) { mutableStateOf(false) }
    TextButton(onClick = { visible = true }, modifier = Modifier.semantics {
        contentDescription = "Vorschau von ${file.name}, ${file.bytes.size} Byte"
    }) {
        Text(if (format == ReaderFormat.Pdf) "PDF-Vorschau · ${file.name}" else "Bildvorschau · ${file.name}")
    }
    if (!visible) return
    val context = LocalContext.current.applicationContext
    var page by remember(file) { mutableIntStateOf(0) }
    val result by produceState<Result<RenderedPage>?>(null, file, page) {
        value = null
        value = withContext(Dispatchers.IO) {
            try {
                Result.success(if (format == ReaderFormat.Image) renderImage(file.bytes)
                    else renderPage(context, file.bytes, page))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                Result.failure(IllegalArgumentException("Preview unavailable"))
            }
        }
    }
    AlertDialog(
        onDismissRequest = { visible = false },
        title = { Text(file.name, Modifier.semantics { heading() }, maxLines = 2) },
        text = {
            Column {
                val current = result
                val image = current?.getOrNull()
                when {
                    current == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
                    image == null -> Text("Vorschau nicht verfügbar. Datei beschädigt, geschützt oder zu groß.")
                    else -> {
                        Image(image.bitmap.asImageBitmap(), "${file.name} · Seite ${page + 1} von ${image.count}",
                            Modifier.fillMaxWidth().heightIn(max = 400.dp))
                        if (image.count > 1) Text("Seite ${page + 1} von ${image.count}",
                            Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                    }
                }
            }
        },
        dismissButton = {
            val count = result?.getOrNull()?.count ?: 0
            if (count > 1) Row {
                TextButton({ page-- }, enabled = page > 0) { Text("Zurück") }
                TextButton({ page++ }, enabled = page + 1 < count) { Text("Weiter") }
            }
        },
        confirmButton = { TextButton({ visible = false }) { Text("Schließen") } }
    )
}
