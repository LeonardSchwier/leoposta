package org.schwier.leoposta

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.Paint
import android.graphics.Rect
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import kotlin.math.roundToInt

internal object ContactImages {
    private const val INPUT_LIMIT = 5 * 1024 * 1024
    private const val MAX_SIDE = 256

    fun read(stream: InputStream): ContactPhoto {
        val buffer = ByteArray(8192)
        val out = ByteArrayOutputStream()
        while (true) {
            val remaining = INPUT_LIMIT - out.size()
            val n = stream.read(buffer, 0, minOf(buffer.size, remaining + 1))
            if (n == -1) break
            require(n in 1..remaining)
            out.write(buffer, 0, n)
        }
        return convert(out.toByteArray())
    }

    @Synchronized fun preview(photo: ContactPhoto): Bitmap = decode(photo.bytes(), photo.mime)

    private fun decode(bytes: ByteArray, expected: String? = null): Bitmap {
        require(bytes.isNotEmpty())
        val source = ImageDecoder.createSource(ByteBuffer.wrap(bytes))
        try {
            return ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                require(!info.isAnimated && info.mimeType in setOf("image/jpeg", "image/png"))
                require(expected == null || info.mimeType == expected)
                val width = info.size.width
                val height = info.size.height
                require(width in 1..8192 && height in 1..8192 && width * height <= 16_000_000)
                val ratio = minOf(1.0, MAX_SIDE.toDouble() / maxOf(width, height))
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.setTargetSize(maxOf(1, (width * ratio).roundToInt()), maxOf(1, (height * ratio).roundToInt()))
                decoder.setOnPartialImageListener { false }
            }
        } catch (_: IOException) {
            throw IllegalArgumentException("Dieses Foto ist beschädigt oder nicht lesbar.")
        }
    }

    @Synchronized private fun convert(bytes: ByteArray): ContactPhoto {
        val source = decode(bytes)
        try {
            var side = maxOf(source.width, source.height)
            var quality = 85
            val paint = Paint(Paint.FILTER_BITMAP_FLAG)
            while (true) {
                val scale = side.toDouble() / maxOf(source.width, source.height)
                val width = maxOf(1, (source.width * scale).roundToInt())
                val height = maxOf(1, (source.height * scale).roundToInt())
                val canvasBitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                try {
                    val canvas = Canvas(canvasBitmap)
                    canvas.drawColor(Color.WHITE)
                    canvas.drawBitmap(source, null, Rect(0, 0, width, height), paint)
                    val output = ByteArrayOutputStream()
                    check(canvasBitmap.compress(Bitmap.CompressFormat.JPEG, quality, output))
                    if (output.size() <= ContactPhoto.maxBytes("image/jpeg")) {
                        return ContactPhoto.from("image/jpeg", output.toByteArray())
                    }
                } finally {
                    canvasBitmap.recycle()
                }
                require(side > 64)
                side = maxOf(64, (side * 0.8).roundToInt())
                quality = maxOf(60, quality - 5)
            }
        } finally {
            source.recycle()
        }
    }
}
