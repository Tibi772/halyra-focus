package com.halyra.focus

import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

/**
 * What the shared app code (src/mobile/shims/native.js) can ask the phone for.
 * Calls arrive on a background thread; anything touching the UI hops to it.
 */
class NativeBridge(private val act: MainActivity) {
    @JavascriptInterface fun readFile(name: String): String? = Store.read(act, name)
    @JavascriptInterface fun writeFile(name: String, data: String): Boolean = Store.write(act, name, data)
    @JavascriptInterface fun removeFile(name: String): Boolean = Store.remove(act, name)

    @JavascriptInterface fun locale(): String = Locale.getDefault().toLanguageTag()
    @JavascriptInterface fun appVersion(): String = BuildConfig.VERSION_NAME

    /** PIN hashing (PBKDF2-HMAC-SHA256); the hash never leaves this phone. */
    @JavascriptInterface fun kdf(password: String, salt: String, len: Int): String {
        val spec = PBEKeySpec(password.toCharArray(), salt.toByteArray(Charsets.UTF_8), 120_000, len.coerceIn(16, 64) * 8)
        val bytes = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).encoded
        return bytes.joinToString("") { "%02x".format(it) }
    }

    @JavascriptInterface fun permissions(): String = Perms.json(act)
    @JavascriptInterface fun requestPermission(kind: String, cb: String) { act.runOnUiThread { act.requestPermission(kind, cb) } }

    @JavascriptInterface fun installedApps(cb: String) {
        Thread { act.callback(cb, try { Apps.listJson(act) } catch (_: Exception) { "[]" }) }.start()
    }

    @JavascriptInterface fun usageToday(pkgsJson: String): String {
        val arr = try { JSONArray(pkgsJson) } catch (_: Exception) { JSONArray() }
        val set = (0 until arr.length()).map { arr.optString(it) }.filter { it.isNotEmpty() }.toSet()
        val out = JSONObject()
        for ((k, v) in Usage.today(act, set)) out.put(k, v)
        return out.toString()
    }

    @JavascriptInterface fun setPlan(json: String): Boolean {
        if (Plan.parse(json) == null) return false
        val ok = Store.write(act, Store.PLAN, json)
        FocusService.start(act)
        return ok
    }

    @JavascriptInterface fun takeStats(): String = NativeStats.take(act)
    @JavascriptInterface fun notify(title: String, body: String) { FocusService.notifyFromUi(act, title, body) }
    @JavascriptInterface fun openUrl(url: String): Boolean { act.runOnUiThread { act.openUrl(url) }; return true }
    @JavascriptInterface fun setChrome(color: String) { act.setChrome(color) }
    @JavascriptInterface fun moveToBack() { act.runOnUiThread { act.moveTaskToBack(true) } }

    /**
     * Save a picture the app drew, and offer to share it.
     *
     * A WebView ignores <a download> on a blob, so the Save button on the
     * rosette did nothing at all on a phone. The page hands the PNG over as
     * base64 instead and it is written through MediaStore, which needs no
     * storage permission on any Android this app supports, then offered to
     * the share sheet - which on a phone is what "save" usually means anyway.
     */
    @JavascriptInterface fun saveImage(name: String, base64: String): Boolean {
        return try {
            val bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT)
            val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_").ifBlank { "halyra.png" }
            val values = android.content.ContentValues().apply {
                put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, safe)
                put(android.provider.MediaStore.Images.Media.MIME_TYPE, "image/png")
                if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) {
                    put(android.provider.MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Halyra Focus")
                }
            }
            val resolver = act.contentResolver
            val uri = resolver.insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return false
            resolver.openOutputStream(uri).use { out -> (out ?: return false).write(bytes) }
            act.runOnUiThread {
                val share = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
                    type = "image/png"
                    putExtra(android.content.Intent.EXTRA_STREAM, uri)
                    addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                try { act.startActivity(android.content.Intent.createChooser(share, null)) } catch (_: Exception) { /* saved anyway */ }
            }
            true
        } catch (_: Exception) {
            false
        }
    }
}
