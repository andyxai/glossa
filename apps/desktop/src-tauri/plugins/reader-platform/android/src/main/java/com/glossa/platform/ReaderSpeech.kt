package com.glossa.platform

import android.app.Activity
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import java.util.Locale
import java.util.UUID

internal class ReaderSpeech(private val activity: Activity) {
    private data class Utterance(val session: String, val id: String, val invoke: Invoke)

    private val handler = Handler(Looper.getMainLooper())
    private val audio = activity.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    private val audioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        if (change < 0) handler.post { interrupted() }
    }
    private var focusRequest: AudioFocusRequest? = null

    private var engine: TextToSpeech? = null
    private var ready = false
    private var foreground = true
    private var destroyed = false
    private var focusSession: String? = null
    private var active: Utterance? = null
    private var lastVoice: Voice? = null
    private val cancelled = LinkedHashSet<String>()
    private val waiting = mutableListOf<(TextToSpeech?) -> Unit>()

    fun voices(invoke: Invoke) = activity.runOnUiThread {
        withEngine { tts ->
            if (tts == null) {
                invoke.resolve(status("engine_unavailable"))
            } else {
                val entries = JSArray()
                availableVoices(tts)
                    .sortedWith(compareBy(Voice::isNetworkConnectionRequired, { it.locale.toLanguageTag() }, Voice::getName))
                    .forEach { voice ->
                        entries.put(JSObject().apply {
                            put("id", voice.name)
                            put("language", voice.locale.toLanguageTag())
                            put("network", voice.isNetworkConnectionRequired)
                        })
                    }
                invoke.resolve(status("ok").apply {
                    put("voices", entries)
                    put("defaultVoice", tts.defaultVoice?.name)
                })
            }
        }
    }

    fun speak(invoke: Invoke, session: String, text: String, language: String?, preferredVoice: String?, rate: Float) =
        activity.runOnUiThread {
            if (destroyed || !foreground || session in cancelled) {
                invoke.resolve(status("interrupted"))
                return@runOnUiThread
            }
            if (active != null) {
                invoke.resolve(status("busy"))
                return@runOnUiThread
            }
            val utterance = Utterance(session, UUID.randomUUID().toString(), invoke)
            active = utterance
            withEngine { tts ->
                if (active !== utterance) return@withEngine
                if (tts == null) {
                    complete(utterance.id, "engine_unavailable")
                    return@withEngine
                }
                if (text.length > TextToSpeech.getMaxSpeechInputLength()) {
                    complete(utterance.id, "speech_failed")
                    return@withEngine
                }
                val voice = chooseVoice(tts, language, preferredVoice)
                if (voice == null) {
                    complete(utterance.id, "voice_unavailable")
                    return@withEngine
                }
                if (!acquireFocus(session)) {
                    complete(utterance.id, "interrupted")
                    return@withEngine
                }
                if (tts.setVoice(voice) != TextToSpeech.SUCCESS ||
                    tts.setSpeechRate(rate) != TextToSpeech.SUCCESS ||
                    tts.speak(text, TextToSpeech.QUEUE_FLUSH, Bundle(), utterance.id) != TextToSpeech.SUCCESS
                ) {
                    complete(utterance.id, "speech_failed")
                    return@withEngine
                }
                lastVoice = voice
            }
        }

    fun stop(invoke: Invoke, session: String) = activity.runOnUiThread {
        rememberCancelled(session)
        if (active?.session == session) stopActive("interrupted")
        if (focusSession == session) releaseFocus()
        invoke.resolve()
    }

    fun onPause() {
        foreground = false
        interrupted()
    }

    fun onResume() {
        foreground = true
    }

    fun onDestroy() {
        destroyed = true
        interrupted()
        engine?.shutdown()
        engine = null
        ready = false
        val requests = waiting.toList()
        waiting.clear()
        requests.forEach { it(null) }
    }

    private fun withEngine(task: (TextToSpeech?) -> Unit) {
        if (destroyed) {
            task(null)
            return
        }
        if (ready) {
            task(engine)
            return
        }
        waiting.add(task)
        if (engine != null) return
        var candidate: TextToSpeech? = null
        candidate = try {
            TextToSpeech(activity.applicationContext) { result ->
                handler.post { initialize(candidate, result) }
            }
        } catch (_: RuntimeException) {
            initialize(null, TextToSpeech.ERROR)
            return
        }
        engine = candidate
        handler.postDelayed({
            if (!ready && engine === candidate) initialize(candidate, TextToSpeech.ERROR)
        }, 8_000)
    }

    private fun initialize(candidate: TextToSpeech?, result: Int) {
        if (destroyed || engine !== candidate || ready) return
        ready = result == TextToSpeech.SUCCESS && candidate != null
        if (ready) {
            candidate?.setAudioAttributes(audioAttributes)
            candidate?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String) {}
                override fun onDone(utteranceId: String) {
                    handler.post { complete(utteranceId, "completed") }
                }
                @Deprecated("Required by UtteranceProgressListener")
                override fun onError(utteranceId: String) {
                    handler.post { complete(utteranceId, "speech_failed") }
                }
                override fun onError(utteranceId: String, errorCode: Int) {
                    handler.post { complete(utteranceId, "speech_failed") }
                }
                override fun onStop(utteranceId: String, interrupted: Boolean) {
                    handler.post { complete(utteranceId, "interrupted") }
                }
            })
        } else {
            candidate?.shutdown()
            engine = null
        }
        val requests = waiting.toList()
        waiting.clear()
        requests.forEach { it(engine) }
    }

    private fun availableVoices(engine: TextToSpeech): List<Voice> =
        engine.voices.orEmpty().filterNot { TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED in it.features.orEmpty() }

    private fun chooseVoice(tts: TextToSpeech, tag: String?, preferredId: String?): Voice? {
        val installed = availableVoices(tts)
        val preferred = installed.firstOrNull { it.name == preferredId }
        val requested = tag?.let(Locale::forLanguageTag)?.takeIf { it.language.isNotEmpty() }
        val offline = installed.filterNot(Voice::isNetworkConnectionRequired)
        if (requested != null) {
            fun matches(voice: Voice): Boolean = voice.locale.language == requested.language &&
                (requested.script.isEmpty() || voice.locale.script.isEmpty() || voice.locale.script == requested.script)
            if (preferred != null && matches(preferred)) return preferred
            // Android engines often omit a Chinese voice's script but report its country.
            val region = requested.country.ifEmpty {
                if (requested.language != "zh") "" else when (requested.script) {
                    "Hant" -> "TW"
                    "Hans" -> "CN"
                    else -> ""
                }
            }
            offline.filter(::matches).maxWithOrNull(
                compareBy<Voice>({ it.locale.country == region }, { it.quality }, { it.name })
            )?.let { return it }
        }
        return preferred
            ?: lastVoice?.let { last -> offline.firstOrNull { it.name == last.name } }
            ?: offline.firstOrNull { it.name == tts.defaultVoice?.name }
            ?: offline.maxWithOrNull(compareBy<Voice>({ it.quality }, { it.name }))
    }

    @Suppress("DEPRECATION")
    private fun acquireFocus(session: String): Boolean {
        if (focusSession == session) return true
        releaseFocus()
        val result = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val request = focusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                .setAudioAttributes(audioAttributes)
                .setWillPauseWhenDucked(true)
                .setOnAudioFocusChangeListener(focusListener, handler)
                .build()
                .also { focusRequest = it }
            audio.requestAudioFocus(request)
        } else {
            audio.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        }
        if (result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
        focusSession = session
        return true
    }

    @Suppress("DEPRECATION")
    private fun releaseFocus() {
        if (focusSession == null) return
        focusSession = null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            focusRequest?.let { audio.abandonAudioFocusRequest(it) }
        } else {
            audio.abandonAudioFocus(focusListener)
        }
    }

    private fun rememberCancelled(session: String) {
        cancelled.add(session)
        if (cancelled.size > 32) cancelled.remove(cancelled.first())
    }

    private fun interrupted() {
        val session = active?.session ?: focusSession
        if (session != null) rememberCancelled(session)
        stopActive("interrupted")
        releaseFocus()
    }

    private fun stopActive(result: String) {
        val pending = active ?: return
        active = null
        engine?.stop()
        pending.invoke.resolve(status(result))
    }

    private fun complete(id: String, result: String) {
        val pending = active?.takeIf { it.id == id } ?: return
        active = null
        if (result != "completed") releaseFocus()
        pending.invoke.resolve(status(result))
    }

    private fun status(result: String) = JSObject().apply { put("status", result) }
}
