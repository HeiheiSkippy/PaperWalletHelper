package io.github.heiheiskippy.paperwallethelper

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.annotation.RequiresApi
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import java.lang.ref.WeakReference
import java.security.KeyStore
import java.security.SecureRandom
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

// The collect sets are encrypted with a data key that is stored only wrapped
// by a Keystore lock key. The lock key needs a screen-lock authentication
// (strong biometric or device PIN) for every single use, given through the
// prompt's CryptoObject, so code that runs while the phone is merely unlocked
// cannot use it. Because the device PIN is accepted, enrolling a fingerprint
// does not invalidate the key; removing the screen lock does.
//
// One per process: every read, write, key use and the end of every operation
// run in order on one store thread, so no two of them overlap even across a
// reloaded JS session. The prompt runs on the main thread and only hands its
// result back to the store thread. Going to the background refuses access at
// once and closes the store when the store thread gets to it.
@RequiresApi(Build.VERSION_CODES.R)
object CollectStore {

  private var storeThread: Thread? = null
  private val store =
    Executors.newSingleThreadExecutor { r -> Thread(r, "collect-store").also { storeThread = it } }
  private val main = Handler(Looper.getMainLooper())

  @Volatile private var app: Context? = null

  // Set on the main thread; read anywhere.
  @Volatile private var foreground = false

  // Main thread only.
  private var host: WeakReference<FragmentActivity>? = null
  private var shown: BiometricPrompt? = null

  // Store thread only.
  private var dataKey: ByteArray? = null
  private var active: Op? = null

  // Numbers each opening, so JS can tell a late result of an earlier one.
  private var session = 0L

  private enum class Kind { OPEN, CREATE }

  private class Op(val kind: Kind, val promise: Promise) {
    // Written on the store thread; the main thread only reads it to skip work.
    val ended = AtomicBoolean(false)

    // A create that made a lock key and has not written its record yet.
    var ownsKey = false
  }

  fun attach(context: Context) {
    app = context.applicationContext
  }

  fun foreground(activity: FragmentActivity) {
    app = activity.applicationContext
    host = WeakReference(activity)
    foreground = true
  }

  fun background() {
    foreground = false
    store.execute { closeOnStore() }
  }

  fun closeLater() {
    store.execute { closeOnStore() }
  }

  fun state(): String = call { stateOnStore() }

  fun open(title: String, promise: Promise) = store.execute { openOnStore(title, promise) }

  fun create(title: String, promise: Promise) = store.execute { createOnStore(title, promise) }

  fun read(): String = call { readOnStore() }

  fun save(json: String): Boolean = call { saveOnStore(json) }

  fun close(): Boolean = call { closeOnStore(); true }

  fun session(): Double = call { currentSession().toDouble() }

  // Closes only if that opening is still the open one.
  fun closeSession(s: Double): Boolean = call {
    if (dataKey != null && session.toDouble() == s) closeOnStore()
    true
  }

  fun erase(): Boolean = call { eraseOnStore() }

  // Waits for a store task. On the store thread itself it runs inline, so a
  // task can never wait on its own queue.
  private fun <T> call(block: () -> T): T {
    if (Thread.currentThread() === storeThread) {
      return block()
    }
    try {
      return store.submit(Callable { block() }).get()
    } catch (e: ExecutionException) {
      throw e.cause ?: e
    }
  }

  private val prefs: SharedPreferences
    get() = app!!.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  // ---- store thread ----

  private fun currentSession(): Long = if (dataKey != null) session else 0L

  private fun stateOnStore(): String {
    when (layout()) {
      Layout.EMPTY, Layout.CREATING -> return STATE_EMPTY
      Layout.UNKNOWN_FORMAT -> return STATE_UNKNOWN
      Layout.CORRUPT -> return STATE_CORRUPT
      Layout.KEY_UNKNOWN -> return STATE_FAILED
      Layout.STORED -> Unit
    }
    val rec =
      try {
        record()
      } catch (e: Corrupt) {
        return STATE_CORRUPT
      }
    if (dataKey != null) {
      return STATE_OPEN
    }
    return try {
      unwrapCipher(rec)
      STATE_LOCKED
    } catch (e: KeyPermanentlyInvalidatedException) {
      STATE_LOST
    } catch (e: MissingKey) {
      STATE_LOST
    } catch (e: Exception) {
      // Not proof the key is gone.
      STATE_FAILED
    }
  }

  private fun openOnStore(title: String, promise: Promise) {
    if (!validTitle(title)) return promise.reject(ERR_FAILED, "title")
    if (!foreground) return promise.reject(ERR_FAILED, "in the background")
    if (active != null) return promise.reject(ERR_BUSY, "an operation is in progress")
    when (layout()) {
      Layout.EMPTY, Layout.CREATING -> return promise.reject(ERR_EMPTY, "nothing stored")
      Layout.UNKNOWN_FORMAT -> return promise.reject(ERR_UNKNOWN, "unknown format")
      Layout.CORRUPT -> return promise.reject(ERR_CORRUPT, "incomplete record")
      Layout.KEY_UNKNOWN -> return promise.reject(ERR_FAILED, "key store")
      Layout.STORED -> Unit
    }
    val cipher =
      try {
        unwrapCipher(record())
      } catch (e: Corrupt) {
        return promise.reject(ERR_CORRUPT, "stored value")
      } catch (e: KeyPermanentlyInvalidatedException) {
        return promise.reject(ERR_LOST, "lock key invalidated")
      } catch (e: MissingKey) {
        return promise.reject(ERR_LOST, "lock key missing")
      } catch (e: Exception) {
        return promise.reject(ERR_FAILED, e.javaClass.simpleName)
      }
    val op = Op(Kind.OPEN, promise)
    active = op
    show(op, title, cipher)
  }

  private fun createOnStore(title: String, promise: Promise) {
    if (!validTitle(title)) return promise.reject(ERR_FAILED, "title")
    if (!foreground) return promise.reject(ERR_FAILED, "in the background")
    if (active != null) return promise.reject(ERR_BUSY, "an operation is in progress")
    when (layout()) {
      Layout.EMPTY, Layout.CREATING -> Unit
      Layout.KEY_UNKNOWN -> return promise.reject(ERR_FAILED, "key store")
      else -> return promise.reject(ERR_EXISTS, "store exists")
    }
    // The mark goes to disk before the key exists, so a key left by a process
    // that died mid-create is known for an unfinished create, not corruption.
    if (!prefs.edit().clear().putString(KEY_CREATING, "1").commit()) {
      prefs.edit().clear().commit()
      return promise.reject(ERR_FAILED, "not written")
    }
    if (!deleteLockKey()) {
      return promise.reject(ERR_FAILED, "old lock key")
    }
    val op = Op(Kind.CREATE, promise)
    op.ownsKey = true
    val cipher =
      try {
        newLockKey()
        Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, lockKey()) }
      } catch (e: Exception) {
        dropCreatedKey(op)
        return promise.reject(ERR_FAILED, e.javaClass.simpleName)
      }
    active = op
    show(op, title, cipher)
  }

  private fun finishOnStore(op: Op, authorized: Cipher) {
    if (active !== op) return
    if (!foreground) return endOnStore(op, ERR_CANCELLED, "in the background")
    try {
      when (op.kind) {
        Kind.OPEN -> finishOpen(op, authorized)
        Kind.CREATE -> finishCreate(op, authorized)
      }
    } catch (e: Corrupt) {
      endOnStore(op, ERR_CORRUPT, "stored value does not decrypt")
    } catch (e: AEADBadTagException) {
      endOnStore(op, ERR_CORRUPT, "wrapped key does not decrypt")
    } catch (e: KeyPermanentlyInvalidatedException) {
      endOnStore(op, ERR_LOST, "lock key invalidated")
    } catch (e: Exception) {
      endOnStore(op, ERR_FAILED, e.javaClass.simpleName)
    }
  }

  private fun finishOpen(op: Op, authorized: Cipher) {
    val rec = record()
    val key = authorized.doFinal(rec.wrapped)
    try {
      if (key.size != DATA_KEY_BYTES) throw Corrupt()
      val text = decrypt(key, rec)
      if (!foreground) return endOnStore(op, ERR_CANCELLED, "in the background")
      dataKey?.fill(0)
      dataKey = key.copyOf()
      session++
      val result = Arguments.createMap()
      result.putDouble("session", session.toDouble())
      result.putString("text", text)
      settle(op) { op.promise.resolve(result) }
    } finally {
      key.fill(0)
    }
  }

  private fun finishCreate(op: Op, authorized: Cipher) {
    val key = ByteArray(DATA_KEY_BYTES).also { SecureRandom().nextBytes(it) }
    try {
      val wrapped = authorized.iv + authorized.doFinal(key)
      // The store starts with an empty list, so a missing value later is
      // corruption and never an empty start.
      val data = seal(key, EMPTY_DOC)
      val ok =
        prefs.edit()
          .clear()
          .putString(KEY_FORMAT, FORMAT)
          .putString(KEY_WRAPPED, encode(wrapped))
          .putString(KEY_DATA, encode(data))
          .commit()
      if (!ok) {
        return endOnStore(op, ERR_FAILED, "not written")
      }
      // The record is complete: its key stays even if the store is not opened now.
      op.ownsKey = false
      if (!foreground) return endOnStore(op, ERR_CANCELLED, "in the background")
      dataKey?.fill(0)
      dataKey = key.copyOf()
      session++
      settle(op) { op.promise.resolve(null) }
    } finally {
      key.fill(0)
    }
  }

  // Ends an operation that did not finish: its unfinished key is removed
  // before anything else can make a new one, and its prompt is cancelled.
  private fun endOnStore(op: Op, code: String, message: String) {
    if (active !== op) return
    val cleaned = dropCreatedKey(op)
    settle(op) { op.promise.reject(if (cleaned) code else ERR_FAILED, message) }
    main.post { cancelShown(op) }
  }

  private fun settle(op: Op, reply: () -> Unit) {
    active = null
    op.ended.set(true)
    reply()
  }

  // false when the unfinished create could not be cleaned up. The create
  // mark stays until the key is known to be gone, so the next create retries.
  private fun dropCreatedKey(op: Op): Boolean {
    if (!op.ownsKey) return true
    if (!deleteLockKey()) {
      prefs.edit().clear().putString(KEY_CREATING, "1").commit()
      return false
    }
    op.ownsKey = false
    // On a failed commit memory is already cleared and disk keeps at most the
    // mark, which reads as empty.
    return prefs.edit().clear().commit()
  }

  private fun readOnStore(): String {
    if (!foreground) throw IllegalStateException("in the background")
    if (layout() != Layout.STORED) throw IllegalStateException("not stored")
    val key = dataKey?.copyOf() ?: throw IllegalStateException("not open")
    try {
      return decrypt(key, record())
    } finally {
      key.fill(0)
    }
  }

  private fun saveOnStore(json: String): Boolean {
    if (!foreground) return false
    if (layout() != Layout.STORED) return false
    if (json.isEmpty() || json.toByteArray(Charsets.UTF_8).size > PLAIN_MAX) return false
    val key = dataKey?.copyOf() ?: return false
    try {
      val data = encode(seal(key, json))
      val previous = prefs.getString(KEY_DATA, null)
      val ok = prefs.edit().putString(KEY_DATA, data).commit()
      if (!ok && previous != null) {
        // Put the old value back in memory so a later read does not show unsaved data.
        prefs.edit().putString(KEY_DATA, previous).commit()
      }
      return ok
    } finally {
      key.fill(0)
    }
  }

  private fun closeOnStore() {
    dataKey?.fill(0)
    dataKey = null
    active?.let { endOnStore(it, ERR_CANCELLED, "closed") }
  }

  // The key is deleted only once the record is gone, so a failed erase
  // leaves a store that still opens.
  private fun eraseOnStore(): Boolean {
    closeOnStore()
    if (!prefs.edit().clear().commit()) return false
    return deleteLockKey()
  }

  // ---- main thread ----

  private fun show(op: Op, title: String, cipher: Cipher) {
    main.post {
      if (op.ended.get()) return@post
      val activity = host?.get()
      if (activity == null || !foreground || activity.isFinishing || activity.isDestroyed) {
        store.execute { endOnStore(op, ERR_FAILED, "no activity") }
        return@post
      }
      if (!PromptSlot.take(op, activity)) {
        store.execute { endOnStore(op, ERR_BUSY, "another prompt is open") }
        return@post
      }
      try {
        val prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), callback(op))
        val info =
          BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setAllowedAuthenticators(
              BiometricManager.Authenticators.BIOMETRIC_STRONG or
                BiometricManager.Authenticators.DEVICE_CREDENTIAL,
            )
            .build()
        shown = prompt
        prompt.authenticate(info, BiometricPrompt.CryptoObject(cipher))
      } catch (e: Exception) {
        shown = null
        PromptSlot.free(op)
        store.execute { endOnStore(op, ERR_FAILED, e.javaClass.simpleName) }
      }
    }
  }

  private fun callback(op: Op) =
    object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
        release(op)
        val authorized = result.cryptoObject?.cipher
        store.execute {
          if (authorized == null) endOnStore(op, ERR_FAILED, "no cipher") else finishOnStore(op, authorized)
        }
      }

      override fun onAuthenticationError(code: Int, message: CharSequence) {
        release(op)
        val cancelled =
          code == BiometricPrompt.ERROR_USER_CANCELED ||
            code == BiometricPrompt.ERROR_NEGATIVE_BUTTON ||
            code == BiometricPrompt.ERROR_CANCELED
        val reply = if (cancelled) ERR_CANCELLED else ERR_FAILED
        store.execute { endOnStore(op, reply, message.toString()) }
      }

      override fun onAuthenticationFailed() = Unit
    }

  // The slot stays taken after the store ended an operation, until the prompt
  // itself reports that it is gone.
  private fun release(op: Op) {
    if (PromptSlot.holds(op)) {
      shown = null
      PromptSlot.free(op)
    }
  }

  private fun cancelShown(op: Op) {
    if (!PromptSlot.holds(op)) return
    try {
      shown?.cancelAuthentication()
    } catch (e: Exception) {
      // The prompt is already going away.
    }
  }

  // ---- record ----

  private enum class Layout { EMPTY, CREATING, STORED, UNKNOWN_FORMAT, CORRUPT, KEY_UNKNOWN }

  // Empty means no field and no lock key. Only the create mark is an
  // unfinished create, whatever the key. A lock key without a record, a record
  // with fields missing or extra, are corrupt; another format number is left alone.
  private fun layout(): Layout {
    val all = prefs.all
    if (all.isEmpty()) {
      return when (lockKeyExists()) {
        null -> Layout.KEY_UNKNOWN
        true -> Layout.CORRUPT
        false -> Layout.EMPTY
      }
    }
    if (all.size == 1 && all[KEY_CREATING] == "1") {
      return Layout.CREATING
    }
    val format = all[KEY_FORMAT]
    if (format != null && format != FORMAT) {
      return Layout.UNKNOWN_FORMAT
    }
    val complete = listOf(KEY_FORMAT, KEY_WRAPPED, KEY_DATA).all { all[it] is String }
    return if (complete && all.size == 3) Layout.STORED else Layout.CORRUPT
  }

  private class Record(val wrapIv: ByteArray, val wrapped: ByteArray, val dataIv: ByteArray, val data: ByteArray)

  // Exact sizes are checked before any key is looked up.
  private fun record(): Record {
    val w = decodeSized(prefs.getString(KEY_WRAPPED, null), WRAPPED_B64_MAX) ?: throw Corrupt()
    val d = decodeSized(prefs.getString(KEY_DATA, null), DATA_B64_MAX) ?: throw Corrupt()
    if (w.size != GCM_IV_BYTES + WRAPPED_BYTES) throw Corrupt()
    if (d.size < GCM_IV_BYTES + GCM_TAG_BYTES + 1 || d.size > GCM_IV_BYTES + GCM_TAG_BYTES + PLAIN_MAX) {
      throw Corrupt()
    }
    return Record(
      w.copyOfRange(0, GCM_IV_BYTES),
      w.copyOfRange(GCM_IV_BYTES, w.size),
      d.copyOfRange(0, GCM_IV_BYTES),
      d.copyOfRange(GCM_IV_BYTES, d.size),
    )
  }

  // IV first, then ciphertext with its tag, in one field (as react-native-keychain does).
  private fun seal(key: ByteArray, text: String): ByteArray {
    val iv = ByteArray(GCM_IV_BYTES).also { SecureRandom().nextBytes(it) }
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(GCM_TAG_BITS, iv))
    return iv + cipher.doFinal(text.toByteArray(Charsets.UTF_8))
  }

  private fun decrypt(key: ByteArray, rec: Record): String =
    try {
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(GCM_TAG_BITS, rec.dataIv))
      val plain = cipher.doFinal(rec.data)
      if (plain.isEmpty() || plain.size > PLAIN_MAX) throw Corrupt()
      String(plain, Charsets.UTF_8)
    } catch (e: AEADBadTagException) {
      throw Corrupt()
    }

  private fun unwrapCipher(rec: Record): Cipher {
    val key = (keyStore().getKey(KEY_ALIAS, null) as? SecretKey) ?: throw MissingKey()
    return Cipher.getInstance(TRANSFORMATION).apply {
      init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, rec.wrapIv))
    }
  }

  private fun lockKey(): SecretKey = keyStore().getKey(KEY_ALIAS, null) as SecretKey

  // null: the key store could not be asked.
  private fun lockKeyExists(): Boolean? =
    try {
      keyStore().containsAlias(KEY_ALIAS)
    } catch (e: Exception) {
      null
    }

  private fun deleteLockKey(): Boolean =
    try {
      keyStore().deleteEntry(KEY_ALIAS)
      true
    } catch (e: Exception) {
      false
    }

  private fun newLockKey() {
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    generator.init(
      KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .setUserAuthenticationRequired(true)
        .setUserAuthenticationParameters(
          0,
          KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL,
        )
        .build(),
    )
    generator.generateKey()
  }

  private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

  private fun encode(b: ByteArray): String = Base64.encodeToString(b, Base64.NO_WRAP)

  // Length is checked before decoding so an oversized value is corrupt, not a crash.
  private fun decodeSized(s: String?, maxChars: Int): ByteArray? {
    if (s == null || s.length > maxChars) return null
    return try {
      Base64.decode(s, Base64.NO_WRAP)
    } catch (e: IllegalArgumentException) {
      null
    }
  }

  private fun validTitle(title: String): Boolean = title.isNotBlank() && title.length <= TITLE_MAX

  private class MissingKey : Exception()

  private class Corrupt : Exception()

  private const val PREFS_NAME = "collect"
  private const val FORMAT = "1"
  private const val KEY_FORMAT = "format"
  private const val KEY_WRAPPED = "wrapped"
  private const val KEY_DATA = "data"
  private const val KEY_CREATING = "creating"
  private const val KEYSTORE = "AndroidKeyStore"
  private const val KEY_ALIAS = "collect-lock"
  private const val TRANSFORMATION = "AES/GCM/NoPadding"
  private const val GCM_TAG_BITS = 128
  private const val GCM_TAG_BYTES = GCM_TAG_BITS / 8
  private const val GCM_IV_BYTES = 12
  private const val DATA_KEY_BYTES = 32
  private const val WRAPPED_BYTES = DATA_KEY_BYTES + GCM_TAG_BYTES
  private const val PLAIN_MAX = 32 * 1024
  private const val WRAPPED_B64_MAX = 88
  private const val DATA_B64_MAX = (GCM_IV_BYTES + PLAIN_MAX + GCM_TAG_BYTES + 2) / 3 * 4
  private const val TITLE_MAX = 200
  private const val EMPTY_DOC = "{\"version\":1,\"sets\":[]}"

  private const val STATE_EMPTY = "empty"
  private const val STATE_LOCKED = "locked"
  private const val STATE_OPEN = "open"
  private const val STATE_LOST = "lost"
  private const val STATE_CORRUPT = "corrupt"
  private const val STATE_UNKNOWN = "unknown-version"
  private const val STATE_FAILED = "failed"

  private const val ERR_CANCELLED = "cancelled"
  private const val ERR_FAILED = "failed"
  private const val ERR_LOST = "lost"
  private const val ERR_CORRUPT = "corrupt"
  private const val ERR_EMPTY = "empty"
  private const val ERR_EXISTS = "exists"
  private const val ERR_BUSY = "busy"
  private const val ERR_UNKNOWN = "unknown-version"
}
