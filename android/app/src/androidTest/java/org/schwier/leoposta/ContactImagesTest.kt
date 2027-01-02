package org.schwier.leoposta

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import java.io.ByteArrayOutputStream
import java.io.InputStream
import org.junit.Assert.*
import org.junit.Test

class ContactImagesTest {
    @Test fun chosenFilesBecomeBoundedJpegsWithWhiteBackground() {
        val raw = fixturePicture(640, 320)
        val photo = ContactImages.read(raw.inputStream())
        assertEquals("image/jpeg", photo.mime)
        assertTrue(photo.dataUri().length <= 40_000)
        assertTrue(photo.bytes()[0] == 0xff.toByte() && photo.bytes()[1] == 0xd8.toByte())
        val shown = ContactImages.preview(photo)
        try {
            assertEquals(256, shown.width)
            assertEquals(128, shown.height)
            val left = shown.getPixel(8, 8)
            val right = shown.getPixel(248, 8)
            assertTrue(Color.blue(left) > 225 && Color.red(left) < 30)
            assertTrue(listOf(Color.red(right), Color.green(right), Color.blue(right)).all { it > 235 })
        } finally {
            shown.recycle()
        }
        val small = ContactPhoto.from("image/png", fixturePicture(13, 27))
        val smallJpeg = ContactImages.read(small.bytes().inputStream())
        for (image in listOf(small, smallJpeg, ContactImages.read(smallJpeg.bytes().inputStream()))) {
            val result = ContactImages.preview(image)
            assertEquals(13, result.width)
            assertEquals(27, result.height)
            result.recycle()
        }
    }

    @Test fun malformedOversizedAndPartialPicturesAreRejected() {
        val png = fixturePicture(300, 225)
        val jpeg = ContactImages.read(png.inputStream()).bytes()
        for (bytes in listOf(byteArrayOf(), "not a photo".toByteArray(),
            "<svg></svg>".toByteArray(), "GIF89a".toByteArray(), png.copyOf(png.size / 2),
            jpeg.copyOf(jpeg.size / 2), fixturePicture(8193, 1))) {
            assertThrows(IllegalArgumentException::class.java) { ContactImages.read(bytes.inputStream()) }
        }
        val stalled = object : InputStream() {
            override fun read(): Int = error("stream did not make progress")
            override fun read(b: ByteArray, off: Int, len: Int) = 0
        }
        assertThrows(IllegalArgumentException::class.java) { ContactImages.read(stalled) }
        var count = 0
        val endless = object : InputStream() {
            override fun read(): Int = error("expected bounded chunks")
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                count += len
                check(count <= 5 * 1024 * 1024 + 1)
                return len
            }
        }
        assertThrows(IllegalArgumentException::class.java) { ContactImages.read(endless) }
        assertEquals(5 * 1024 * 1024 + 1, count)
    }
}

internal fun fixturePicture(width: Int, height: Int): ByteArray {
    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    return try {
        Canvas(bitmap).drawRect(0f, 0f, width / 2f, height.toFloat(), Paint().apply { color = Color.BLUE })
        ByteArrayOutputStream().use { out ->
            check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, out))
            out.toByteArray()
        }
    } finally {
        bitmap.recycle()
    }
}
