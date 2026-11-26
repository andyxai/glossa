package com.glossa.reader

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.provider.Settings
import android.webkit.WebView

class MainActivity : Activity() {
    private var webViewNotice: AlertDialog? = null

    override fun onResume() {
        super.onResume()
        if (!openReader() && webViewNotice?.isShowing != true) {
            showWebViewNotice()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
    }

    override fun onDestroy() {
        webViewNotice?.dismiss()
        super.onDestroy()
    }

    private fun openReader(): Boolean {
        if (WebView.getCurrentWebViewPackage() == null) return false

        startActivity(Intent(intent).setClass(this, ReaderActivity::class.java))
        finish()
        return true
    }

    private fun showWebViewNotice() {
        val dialog = AlertDialog.Builder(this)
            .setTitle(R.string.glossa_webview_required)
            .setMessage(R.string.glossa_webview_resolution)
            .setPositiveButton(R.string.glossa_open_application_settings, null)
            .setNegativeButton(R.string.glossa_retry_launch, null)
            .setOnCancelListener { finish() }
            .show()
        webViewNotice = dialog

        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            try {
                startActivity(Intent(Settings.ACTION_APPLICATION_SETTINGS))
            } catch (_: ActivityNotFoundException) {
                startActivity(Intent(Settings.ACTION_SETTINGS))
            }
        }
        dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setOnClickListener { openReader() }
    }
}
