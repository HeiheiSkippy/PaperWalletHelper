package io.github.heiheiskippy.paperwallethelper

import android.os.Build
import androidx.annotation.RequiresApi
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import io.github.heiheiskippy.paperwallethelper.specs.NativeCollectStoreSpec

// The JS face of CollectStore, which is one per process and outlives a
// reloaded JS session.
@RequiresApi(Build.VERSION_CODES.R)
class CollectStoreModule(reactContext: ReactApplicationContext) :
  NativeCollectStoreSpec(reactContext) {

  init {
    CollectStore.attach(reactContext)
  }

  override fun getName(): String = NAME

  override fun state(): String = CollectStore.state()

  override fun open(title: String, promise: Promise) = CollectStore.open(title, promise)

  override fun create(title: String, promise: Promise) = CollectStore.create(title, promise)

  override fun read(): String = CollectStore.read()

  override fun save(json: String): Boolean = CollectStore.save(json)

  override fun close(): Boolean = CollectStore.close()

  override fun session(): Double = CollectStore.session()

  override fun closeSession(session: Double): Boolean = CollectStore.closeSession(session)

  override fun erase(): Boolean = CollectStore.erase()

  // The session that opened the store is gone; nothing it started may finish.
  override fun invalidate() {
    CollectStore.closeLater()
    super.invalidate()
  }

  companion object {
    const val NAME = "CollectStore"
  }
}
