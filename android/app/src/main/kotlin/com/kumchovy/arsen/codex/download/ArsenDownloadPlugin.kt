package com.kumchovy.arsen.codex.download

import android.app.Activity
import android.content.Intent
import android.provider.OpenableColumns
import android.widget.Toast
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@CapacitorPlugin(name = "ArsenDownload")
class ArsenDownloadPlugin : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    @PluginMethod
    fun saveFile(call: PluginCall) {
        val filename = call.getString("filename")
        val mimeType = call.getString("mimeType")
        val content = call.getString("content")
        if (filename.isNullOrBlank() || filename.length > 180 || filename.any { it == '/' || it == '\\' || it.isISOControl() }) {
            call.reject("Nombre de archivo inválido")
            return
        }
        if (mimeType !in setOf("application/json", "text/csv") || content == null) {
            call.reject("Formato de archivo inválido")
            return
        }

        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mimeType
            putExtra(Intent.EXTRA_TITLE, filename)
        }
        try {
            startActivityForResult(call, intent, "saveFileResult")
        } catch (_: Exception) {
            call.reject("No se pudo abrir el selector para guardar el archivo")
        }
    }

    @ActivityCallback
    fun saveFileResult(call: PluginCall, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            call.resolve(JSObject().put("saved", false))
            return
        }

        val requestedFilename = call.getString("filename") ?: "archivo"
        val content = call.getString("content") ?: run {
            call.reject("No se pudo leer el archivo exportado")
            return
        }
        scope.launch {
            try {
                val filename = withContext(Dispatchers.IO) {
                    context.contentResolver.openOutputStream(uri, "wt")?.use { output ->
                        output.write(content.toByteArray(Charsets.UTF_8))
                    } ?: throw IllegalStateException("No se pudo abrir el archivo")
                    runCatching {
                        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                            if (cursor.moveToFirst()) cursor.getString(0) else null
                        }
                    }.getOrNull()?.takeIf { it.isNotBlank() } ?: requestedFilename
                }
                Toast.makeText(context, "Archivo guardado: $filename", Toast.LENGTH_LONG).show()
                call.resolve(JSObject().put("saved", true).put("filename", filename))
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                call.reject("No se pudo guardar el archivo")
            }
        }
    }

    override fun handleOnDestroy() {
        scope.cancel()
        super.handleOnDestroy()
    }
}
