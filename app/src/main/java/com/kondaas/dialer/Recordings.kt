package com.kondaas.dialer

import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File

/** Saves a downloaded recording where the person can find it. */
object Recordings {
    /** Returns a short description of where the file went. */
    fun saveToDownloads(context: Context, source: File, fileName: String): String {
        if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                put(MediaStore.Downloads.MIME_TYPE, "audio/mpeg")
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Kondaas")
            }
            val uri = context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("Downloads folder not available")
            context.contentResolver.openOutputStream(uri)!!.use { out -> source.inputStream().use { it.copyTo(out) } }
            return "Downloads/Kondaas/$fileName"
        }
        // Android 8–9: the app's own Downloads folder (no storage permission needed).
        val dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir
        val dest = File(dir, fileName)
        source.copyTo(dest, overwrite = true)
        return dest.absolutePath
    }
}
