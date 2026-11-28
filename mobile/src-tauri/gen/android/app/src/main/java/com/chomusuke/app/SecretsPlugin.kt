package com.chomusuke.app

import android.app.Activity
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val KEYSTORE = "AndroidKeyStore"
private const val ALIAS = "chomusuke-secrets"
private const val PREFS = "chomusuke-secrets"
private const val WRAPPED_KEY = "dataKey"
private const val GCM_TAG_BITS = 128
private const val GCM_IV_BYTES = 12

/**
 * Hands the page the data key its secret box encrypts with. The key never leaves the device unwrapped: it is stored in
 * app-private preferences, sealed by an AES-GCM key that lives in the Keystore and can't be exported.
 */
@TauriPlugin
class SecretsPlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun dataKey(invoke: Invoke) {
    try {
      val key = Base64.encodeToString(loadOrCreateDataKey(), Base64.NO_WRAP)
      invoke.resolve(JSObject().put("key", key))
    } catch (e: Exception) {
      invoke.reject(e.message ?: e.toString())
    }
  }

  @Synchronized
  private fun loadOrCreateDataKey(): ByteArray {
    val prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    // A wrapped key without its Keystore key throws instead of being replaced: a new key would orphan saved secrets.
    prefs.getString(WRAPPED_KEY, null)?.let { return unwrap(Base64.decode(it, Base64.NO_WRAP)) }

    val dataKey = ByteArray(32).also { SecureRandom().nextBytes(it) }
    val wrapped = Base64.encodeToString(wrap(dataKey), Base64.NO_WRAP)
    // commit, not apply: the key must be on disk before any secret is encrypted with it.
    check(prefs.edit().putString(WRAPPED_KEY, wrapped).commit()) { "Couldn't save the data key" }
    return dataKey
  }

  /** iv | ciphertext; the Keystore picks the IV. */
  private fun wrap(dataKey: ByteArray): ByteArray {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, keystoreKey() ?: createKeystoreKey())
    return cipher.iv + cipher.doFinal(dataKey)
  }

  private fun unwrap(wrapped: ByteArray): ByteArray {
    val key = keystoreKey() ?: error("The Keystore key for saved secrets is gone")
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, wrapped, 0, GCM_IV_BYTES))
    return cipher.doFinal(wrapped, GCM_IV_BYTES, wrapped.size - GCM_IV_BYTES)
  }

  private fun keystoreKey(): SecretKey? =
    KeyStore.getInstance(KEYSTORE).apply { load(null) }.getKey(ALIAS, null) as SecretKey?

  private fun createKeystoreKey(): SecretKey {
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    generator.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
    )
    return generator.generateKey()
  }
}
