package com.kondaas.dialer

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import android.util.LruCache
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File

/** Photos, videos, voice messages and files of the chat. They are kept on this phone; the switch only passes them on. */
object Media {
    const val MAX = 25L * 1024 * 1024
    class Ready(val file: File, val name: String, val mime: String, val w: Int = 0, val h: Int = 0, val secs: Int = 0, val thumb: String = "")

    private val bitmaps = object : LruCache<String, Bitmap>((Runtime.getRuntime().maxMemory() / 1024 / 8).toInt()) { override fun sizeOf(k: String, b: Bitmap) = b.byteCount / 1024 }
    private fun dir(c: Context) = File(c.filesDir, "media").apply { mkdirs() }
    fun file(c: Context, m: JSONObject): File {
        val ext = m.optString("name").substringAfterLast('.', "").filter { it.isLetterOrDigit() }.take(8).ifEmpty { MimeTypeMap.getSingleton().getExtensionFromMimeType(m.optString("mime")) ?: "bin" }
        return File(dir(c), m.getString("id").filter { it.isLetterOrDigit() || it == '-' } + "." + ext)
    }
    fun has(c: Context, m: JSONObject) = file(c, m).length() > 0
    fun uri(c: Context, f: File): Uri = FileProvider.getUriForFile(c, c.packageName + ".files", f)

    /** Gets the file from the switch if this phone doesn't have it, then tells the switch it arrived. */
    @Synchronized fun fetch(c: Context, store: Store, m: JSONObject): File {
        val f = file(c, m)
        if (f.length() == 0L) {
            Api(store).download("/api/app/media/${m.getString("id")}", f)
            try { Api(store).post("/api/app/media/${m.getString("id")}/got") } catch (_: Exception) { /* it goes away by itself after a week */ }
        }
        return f
    }
    /** My own photo stays on my phone too. */
    fun keep(c: Context, id: String, r: Ready) { r.file.copyTo(file(c, JSONObject().put("id", id).put("name", r.name).put("mime", r.mime)), overwrite = true); if (r.file.parentFile == c.cacheDir) r.file.delete() }

    fun send(c: Context, store: Store, r: Ready): String {
        if (r.file.length() > MAX) throw ApiException(413, "That is too big. The limit is 25 MB.")
        return Api(store).upload(r.file, r.name, r.mime, r.w, r.h, r.secs, r.thumb).also { keep(c, it, r) }
    }

    fun thumb(m: JSONObject): Bitmap? = m.optString("thumb").takeIf { it.isNotEmpty() && !m.isNull("thumb") }?.let { t ->
        bitmaps.get("t" + m.optString("id")) ?: try { Base64.decode(t, Base64.DEFAULT).let { BitmapFactory.decodeByteArray(it, 0, it.size) }?.also { bitmaps.put("t" + m.optString("id"), it) } } catch (_: Exception) { null }
    }
    /** The picture if it is already loaded, so a redraw doesn't blink. */
    fun ready(f: File, max: Int = 1200): Bitmap? = bitmaps.get(f.path + max)
    fun picture(f: File, max: Int = 1200): Bitmap? = bitmaps.get(f.path + max) ?: load(max) { f.inputStream() }?.also { bitmaps.put(f.path + max, it) }

    private fun load(max: Int, open: () -> java.io.InputStream): Bitmap? {
        val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        open().use { BitmapFactory.decodeStream(it, null, o) }
        if (o.outWidth <= 0) return null
        var s = 1; while (maxOf(o.outWidth, o.outHeight) / (s * 2) >= max) s *= 2
        val b = open().use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = s }) } ?: return null
        val turn = try { open().use { when (ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1)) { 6 -> 90f; 3 -> 180f; 8 -> 270f; else -> 0f } } } catch (_: Exception) { 0f }
        val k = minOf(1f, max.toFloat() / maxOf(b.width, b.height))
        return if (k == 1f && turn == 0f) b else Bitmap.createBitmap(b, 0, 0, b.width, b.height, Matrix().apply { postScale(k, k); postRotate(turn) }, true)
    }
    private fun tiny(b: Bitmap): String {
        val k = 160f / maxOf(b.width, b.height)
        val s = Bitmap.createScaledBitmap(b, maxOf(1, (b.width * k).toInt()), maxOf(1, (b.height * k).toInt()), true)
        return Base64.encodeToString(ByteArrayOutputStream().also { s.compress(Bitmap.CompressFormat.JPEG, 50, it) }.toByteArray(), Base64.NO_WRAP)
    }

    /** Prepares something picked or recorded for sending: photos get smaller, everything gets a preview. */
    fun prepare(c: Context, u: Uri, given: String? = null): Ready {
        val cr = c.contentResolver
        var name = given ?: "file"; var size = -1L
        if (given == null) cr.query(u, null, null, null, null)?.use { if (it.moveToFirst()) { it.getColumnIndex(OpenableColumns.DISPLAY_NAME).let { i -> if (i >= 0) name = it.getString(i) ?: name }; it.getColumnIndex(OpenableColumns.SIZE).let { i -> if (i >= 0 && !it.isNull(i)) size = it.getLong(i) } } }
        val mime = cr.getType(u) ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"
        val out = File(c.cacheDir, "send-" + System.nanoTime())
        if (mime.startsWith("image/") && mime != "image/gif") {
            val b = load(1600) { cr.openInputStream(u)!! } ?: throw ApiException(400, "That photo can't be read.")
            val flat = Bitmap.createBitmap(b.width, b.height, Bitmap.Config.ARGB_8888).also { android.graphics.Canvas(it).apply { drawColor(-1); drawBitmap(b, 0f, 0f, null) } }
            out.outputStream().use { flat.compress(Bitmap.CompressFormat.JPEG, 82, it) }
            return Ready(out, name.substringBeforeLast('.') + ".jpg", "image/jpeg", b.width, b.height, thumb = tiny(flat))
        }
        if (size > MAX) throw ApiException(413, "That is too big. The limit is 25 MB.")
        cr.openInputStream(u)!!.use { i -> out.outputStream().use { o -> val buf = ByteArray(65536); var n = 0L; while (true) { val k = i.read(buf); if (k < 0) break; n += k; if (n > MAX) { out.delete(); throw ApiException(413, "That is too big. The limit is 25 MB.") }; o.write(buf, 0, k) } } }
        if (mime.startsWith("video/") || mime.startsWith("audio/")) {
            val r = MediaMetadataRetriever()
            try {
                r.setDataSource(out.path)
                val secs = ((r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0) / 1000).toInt()
                val pic = if (mime.startsWith("video/")) r.getFrameAtTime(0) else null
                return Ready(out, name, mime, pic?.width ?: 0, pic?.height ?: 0, secs, pic?.let { tiny(it) } ?: "")
            } catch (_: Exception) { } finally { r.release() }
        }
        return Ready(out, name, mime)
    }

    fun view(c: Context, f: File, mime: String) {
        val real = MimeTypeMap.getSingleton().getMimeTypeFromExtension(f.extension.lowercase()) ?: mime
        c.startActivity(Intent.createChooser(Intent(Intent.ACTION_VIEW).setDataAndType(uri(c, f), real).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), "Open with"))
    }
    fun share(c: Context, f: File, mime: String) = c.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri(c, f)).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), "Share"))

    /** Copies it to the phone's gallery or downloads. False on old phones, where the share menu is used instead. */
    fun save(c: Context, f: File, m: JSONObject): Boolean {
        if (Build.VERSION.SDK_INT < 29) { share(c, f, m.optString("mime")); return false }
        val kind = m.optString("kind")
        val (table, folder) = when (kind) {
            "image" -> MediaStore.Images.Media.EXTERNAL_CONTENT_URI to Environment.DIRECTORY_PICTURES
            "video" -> MediaStore.Video.Media.EXTERNAL_CONTENT_URI to Environment.DIRECTORY_MOVIES
            else -> MediaStore.Downloads.EXTERNAL_CONTENT_URI to Environment.DIRECTORY_DOWNLOADS
        }
        val u = c.contentResolver.insert(table, ContentValues().apply { put(MediaStore.MediaColumns.DISPLAY_NAME, m.optString("name")); put(MediaStore.MediaColumns.MIME_TYPE, m.optString("mime")); put(MediaStore.MediaColumns.RELATIVE_PATH, "$folder/Kondaas") }) ?: return false
        c.contentResolver.openOutputStream(u)!!.use { o -> f.inputStream().use { it.copyTo(o) } }
        return true
    }
    fun size(n: Long) = if (n > 1_000_000) String.format("%.1f MB", n / 1e6) else "${maxOf(1, n / 1000)} KB"
    fun clock(s: Int) = "${s / 60}:${String.format("%02d", s % 60)}"
}
