package com.glossa.platform

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Resources
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.speech.tts.TextToSpeech
import android.util.AtomicFile
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import org.json.JSONArray

private val askAppPackages = mapOf(
    "doubao" to listOf("com.larus.nova"),
    "qianwen" to listOf("com.aliyun.tongyi", "com.aliyun.tongyi.gp", "com.tongyi.intl"),
    "chatgpt" to listOf("com.openai.chatgpt"),
    "grok" to listOf("ai.x.grok"),
)

@InvokeArg
class OpenWebArgs {
    lateinit var url: String
}

@InvokeArg
class ShareTextArgs {
    lateinit var text: String
    lateinit var title: String
    var target: String? = null
}

@InvokeArg
class PickBooksArgs {
    var downloads = false
}

@InvokeArg
class BookBatchArgs {
    lateinit var batchId: String
    var completedPaths: List<String> = emptyList()
    var selectedIndexes: List<Int>? = null
}

@InvokeArg
class ReaderFolderArgs {
    var sourceId: String? = null
    var downloads = false
}

@InvokeArg
class ReaderScanArgs {
    lateinit var sourceId: String
    var offset = 0
    var formats: List<String> = DEFAULT_READER_SCAN_FORMATS
    var excluded: List<String> = emptyList()
    var changesOnly = false
}

@InvokeArg
class ReaderScanPreviewArgs {
    lateinit var batchId: String
    var index = -1
}

@InvokeArg
class ReadingWindowArgs {
    var immersive = false
    var brightness: Double? = null
}

@InvokeArg
class SpeakReaderTextArgs {
    lateinit var session: String
    lateinit var text: String
    var language: String? = null
    var voice: String? = null
    var rate = 1.0
}

@InvokeArg
class ReaderSpeechSessionArgs {
    lateinit var session: String
}

@TauriPlugin
class ReaderPlatform(private val host: Activity) : Plugin(host) {
    private val files = ReaderFiles(host)
    private val folders = ReaderFolders(host.applicationContext, files)
    private val speech = ReaderSpeech(host)
    private val aiCredentials = AiCredentials(host.applicationContext)

    override fun load(webView: WebView) {
        // WebView 144 began passing system-bar and cutout insets to CSS in all layouts.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val milestone = WebView.getCurrentWebViewPackage()?.versionName?.substringBefore('.')?.toIntOrNull()
            if (milestone != null && milestone >= 144) return
        }

        host.runOnUiThread {
            val content = host.findViewById<View>(android.R.id.content) ?: return@runOnUiThread
            val safeArea = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
                val padding = insets.getInsets(safeArea)
                view.setPadding(padding.left, padding.top, padding.right, padding.bottom)
                WindowInsetsCompat.Builder(insets).setInsets(safeArea, Insets.NONE).build()
            }
            ViewCompat.requestApplyInsets(content)
        }
    }

    override fun onPause(activity: AppCompatActivity) {
        folders.onPause()
        speech.onPause()
    }

    override fun onResume(activity: AppCompatActivity) {
        folders.onResume()
        speech.onResume()
    }

    override fun onDestroy(activity: AppCompatActivity) = speech.onDestroy()

    @Command
    fun prepareBundledDictionaries(invoke: Invoke) {
        try {
            val root = File(host.filesDir, "bundled-dictionaries")
            val directory = File(root, "dicts")
            check(directory.isDirectory || directory.mkdirs()) { "Cannot create dictionary directory" }
            val installed = File(root, "apk")
            val apk = host.applicationInfo.sourceDir
            val stamp = "$apk:${File(apk).lastModified()}"
            val assets = host.assets.list("resources/dicts").orEmpty().toSet()
            val changed = !installed.isFile || installed.readText() != stamp
            for (name in listOf("wordnet.sqlite3", "cedict.sqlite3")) {
                val file = File(directory, name)
                val atomic = AtomicFile(file)
                if (name !in assets) {
                    atomic.delete()
                } else if (changed || !file.isFile) {
                    host.assets.open("resources/dicts/$name").use { input ->
                        val output = atomic.startWrite()
                        try {
                            input.copyTo(output)
                            atomic.finishWrite(output)
                        } catch (error: Exception) {
                            atomic.failWrite(output)
                            throw error
                        }
                    }
                }
            }
            if (changed) installed.writeText(stamp)
            invoke.resolve(JSObject().apply { put("path", root.absolutePath) })
        } catch (error: Exception) {
            invoke.reject("Cannot prepare bundled dictionaries", error)
        }
    }

    @Command
    fun readerVoices(invoke: Invoke) = speech.voices(invoke)

    @Command
    fun aiCredential(invoke: Invoke) = aiCredentials.handle(invoke)

    @Command
    fun speakReaderText(invoke: Invoke) {
        val args = invoke.parseArgs(SpeakReaderTextArgs::class.java)
        speech.speak(invoke, args.session, args.text, args.language, args.voice, args.rate.toFloat())
    }

    @Command
    fun stopReaderSpeech(invoke: Invoke) {
        speech.stop(invoke, invoke.parseArgs(ReaderSpeechSessionArgs::class.java).session)
    }

    @Command
    fun installReaderVoice(invoke: Invoke) {
        launch(invoke, Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA))
    }

    @Command
    fun systemLocale(invoke: Invoke) {
        val locales = Resources.getSystem().configuration.locales
        if (locales.isEmpty) invoke.resolve() else invoke.resolveObject(locales[0].toLanguageTag())
    }

    @Command
    fun applyReadingWindow(invoke: Invoke) {
        val args = invoke.parseArgs(ReadingWindowArgs::class.java)
        host.runOnUiThread {
            val window = host.window
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            if (args.immersive) {
                controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                controller.hide(WindowInsetsCompat.Type.systemBars())
            } else {
                controller.show(WindowInsetsCompat.Type.systemBars())
                controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_DEFAULT
            }
            val attrs = window.attributes
            attrs.screenBrightness = args.brightness?.toFloat() ?: WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
            window.attributes = attrs
            invoke.resolve()
        }
    }

    @Command
    fun pickBooks(invoke: Invoke) {
        val args = invoke.parseArgs(PickBooksArgs::class.java)
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            if (args.downloads && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val downloads = DocumentsContract.buildDocumentUri(
                    "com.android.providers.downloads.documents", "downloads"
                )
                putExtra(DocumentsContract.EXTRA_INITIAL_URI, downloads)
            }
        }
        host.runOnUiThread {
            try {
                startActivityForResult(invoke, intent, "booksPicked")
            } catch (_: RuntimeException) {
                invoke.reject("launch_failed")
            }
        }
    }

    @ActivityCallback
    fun booksPicked(invoke: Invoke, result: ActivityResult) {
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) {
            invoke.resolve()
            return
        }
        files.preview(invoke, data)
    }

    @Command
    fun listFolders(invoke: Invoke) = folders.list(invoke)

    @Command
    fun refreshFolders(invoke: Invoke) = folders.refresh(invoke)

    @Command
    fun pickFolder(invoke: Invoke) {
        val args = invoke.parseArgs(ReaderFolderArgs::class.java)
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION
                or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        ).apply {
            if (args.downloads && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val downloads = DocumentsContract.buildDocumentUri(
                    "com.android.externalstorage.documents", "primary:Download"
                )
                putExtra(DocumentsContract.EXTRA_INITIAL_URI, downloads)
            }
        }
        host.runOnUiThread {
            try {
                startActivityForResult(invoke, intent, "folderPicked")
            } catch (_: RuntimeException) {
                invoke.reject("launch_failed")
            }
        }
    }

    @ActivityCallback
    fun folderPicked(invoke: Invoke, result: ActivityResult) {
        val response = result.data
        if (result.resultCode != Activity.RESULT_OK || response == null) {
            invoke.resolve()
            return
        }
        folders.add(invoke, response, invoke.parseArgs(ReaderFolderArgs::class.java).sourceId)
    }

    @Command
    fun forgetFolder(invoke: Invoke) {
        val id = invoke.parseArgs(ReaderFolderArgs::class.java).sourceId ?: return invoke.reject("invalid_folder")
        folders.forget(invoke, id)
    }

    @Command
    fun cancelScan(invoke: Invoke) {
        val id = invoke.parseArgs(ReaderFolderArgs::class.java).sourceId ?: return invoke.reject("invalid_folder")
        folders.cancel(invoke, id)
    }

    @Command
    fun scanFolder(invoke: Invoke) {
        val args = invoke.parseArgs(ReaderScanArgs::class.java)
        folders.scan(invoke, args.sourceId, args.offset, args.formats, args.excluded, args.changesOnly)
    }

    @Command
    fun scanPreviewSource(invoke: Invoke) {
        val args = invoke.parseArgs(ReaderScanPreviewArgs::class.java)
        files.previewSource(invoke, args.batchId, args.index)
    }

    @Command
    fun stageBooks(invoke: Invoke) {
        val args = invoke.parseArgs(BookBatchArgs::class.java)
        files.stage(invoke, args.batchId, args.selectedIndexes)
    }

    @Command
    fun releaseBooks(invoke: Invoke) {
        val args = invoke.parseArgs(BookBatchArgs::class.java)
        files.release(invoke, args.batchId, args.completedPaths, folders::acknowledge)
    }

    @Command
    fun openWeb(invoke: Invoke) {
        val args = invoke.parseArgs(OpenWebArgs::class.java)
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(args.url))
            .addCategory(Intent.CATEGORY_BROWSABLE)
        launch(invoke, intent)
    }

    @Command
    fun installedAskApps(invoke: Invoke) {
        val manager = host.packageManager
        val installed = askAppPackages.filterValues { packages ->
            packages.any { packageName ->
                try {
                    @Suppress("DEPRECATION")
                    manager.getPackageInfo(packageName, 0)
                    true
                } catch (_: PackageManager.NameNotFoundException) {
                    false
                }
            }
        }.keys
        invoke.resolve(JSObject().apply { put("installed", JSONArray(installed)) })
    }

    @Command
    fun shareText(invoke: Invoke) {
        val args = invoke.parseArgs(ShareTextArgs::class.java)
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, args.text)
        }
        val target = args.target
        if (target != null) {
            val packages = askAppPackages[target] ?: run {
                invoke.reject("invalid_target")
                return
            }
            shareToApp(invoke, intent, args, packages)
            return
        }
        val chooser = Intent.createChooser(intent, args.title)
        val installedAiTargets = listOf("me.rerere.rikkahub", "com.skythinker.gptassistant")
            .mapNotNull { packageName ->
                val targeted = Intent(intent).setPackage(packageName)
                val activity = targeted.resolveActivity(host.packageManager) ?: return@mapNotNull null
                targeted.setComponent(activity)
            }
        if (installedAiTargets.isNotEmpty()) {
            chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, installedAiTargets.toTypedArray())
        }
        launch(invoke, chooser)
    }

    private fun shareToApp(invoke: Invoke, share: Intent, args: ShareTextArgs, packages: List<String>) {
        host.runOnUiThread {
            try {
                val manager = host.packageManager
                for (packageName in packages) {
                    val targeted = Intent(share).setPackage(packageName)
                    try {
                        host.startActivity(targeted)
                        invoke.resolve()
                        return@runOnUiThread
                    } catch (_: ActivityNotFoundException) {
                        // Try another edition, then fall back to the launcher.
                    } catch (_: SecurityException) {
                        // A handler can be present without being available to callers.
                    }
                }
                val launcher = packages.firstNotNullOfOrNull(manager::getLaunchIntentForPackage)
                if (launcher == null) {
                    invoke.resolve(JSObject().apply { put("unavailable", true) })
                    return@runOnUiThread
                }
                val clipboard = host.getSystemService(ClipboardManager::class.java)
                    ?: throw IllegalStateException("clipboard unavailable")
                clipboard.setPrimaryClip(ClipData.newPlainText(args.title, args.text))
                host.startActivity(launcher)
                invoke.resolve()
            } catch (_: RuntimeException) {
                invoke.reject("launch_failed")
            }
        }
    }

    @Command
    fun lookupText(invoke: Invoke) {
        val args = invoke.parseArgs(ShareTextArgs::class.java)
        val intent = Intent(Intent.ACTION_PROCESS_TEXT).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_PROCESS_TEXT, args.text)
            putExtra(Intent.EXTRA_PROCESS_TEXT_READONLY, true)
        }
        host.runOnUiThread {
            val manager = host.packageManager
            val candidates = manager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
            if (candidates.isEmpty()) {
                invoke.reject("no_handler")
                return@runOnUiThread
            }
            val labels: Array<CharSequence> = candidates.map { it.loadLabel(manager) }.toTypedArray()
            AlertDialog.Builder(host)
                .setTitle(args.title)
                .setItems(labels) { _, index ->
                    val target = candidates[index].activityInfo
                    launch(invoke, Intent(intent).setComponent(ComponentName(target.packageName, target.name)))
                }
                .setNegativeButton(android.R.string.cancel) { _, _ -> invoke.resolve() }
                .setOnCancelListener { invoke.resolve() }
                .show()
        }
    }

    private fun launch(invoke: Invoke, intent: Intent) {
        host.runOnUiThread {
            try {
                host.startActivity(intent)
                invoke.resolve()
            } catch (_: ActivityNotFoundException) {
                invoke.reject("no_handler")
            } catch (_: RuntimeException) {
                invoke.reject("launch_failed")
            }
        }
    }
}
