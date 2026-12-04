package com.glossa.platform

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import app.tauri.annotation.InvokeArg
import app.tauri.plugin.Invoke
import java.security.KeyStore
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class AiCredentialArgs {
    lateinit var action: String
    lateinit var account: String
    var secret: String? = null
}

internal class AiCredentials(context: Context) {
    private val preferences = context.getSharedPreferences(ALIAS, Context.MODE_PRIVATE)

    fun handle(invoke: Invoke) {
        executor.execute {
            try {
                val args = invoke.parseArgs(AiCredentialArgs::class.java)
                require(ACCOUNT.matches(args.account))
                when (args.action) {
                    "get" -> {
                        val secret = read(args.account)
                        if (secret == null) invoke.resolve() else invoke.resolveObject(secret)
                    }
                    "set" -> {
                        val secret = requireNotNull(args.secret).encodeToByteArray()
                        require(secret.size in 1..4096)
                        val cipher = Cipher.getInstance(TRANSFORMATION)
                        cipher.init(Cipher.ENCRYPT_MODE, key(create = true))
                        cipher.updateAAD(args.account.encodeToByteArray())
                        val encrypted = cipher.iv + cipher.doFinal(secret)
                        check(preferences.edit().putString(args.account, Base64.encodeToString(encrypted, Base64.NO_WRAP)).commit())
                        invoke.resolve()
                    }
                    "delete" -> {
                        val existed = preferences.contains(args.account)
                        if (existed) check(preferences.edit().remove(args.account).commit())
                        invoke.resolveObject(existed)
                    }
                    else -> invoke.reject("invalid_credential_action")
                }
            } catch (_: Exception) {
                invoke.reject("credential_store_failed")
            }
        }
    }

    private fun read(account: String): String? {
        val encoded = preferences.getString(account, null) ?: return null
        val encrypted = Base64.decode(encoded, Base64.NO_WRAP)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key(create = false), GCMParameterSpec(128, encrypted, 0, 12))
        cipher.updateAAD(account.encodeToByteArray())
        return cipher.doFinal(encrypted, 12, encrypted.size - 12).decodeToString()
    }

    private fun key(create: Boolean): SecretKey {
        val keyStore = KeyStore.getInstance(PROVIDER).apply { load(null) }
        (keyStore.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        check(create)
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER).apply {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build()
            )
        }.generateKey()
    }

    private companion object {
        const val ALIAS = "com.glossa.ai.credentials"
        const val PROVIDER = "AndroidKeyStore"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        val ACCOUNT = Regex("[A-Za-z0-9._-]{1,64}")
        val executor = Executors.newSingleThreadExecutor()
    }
}
