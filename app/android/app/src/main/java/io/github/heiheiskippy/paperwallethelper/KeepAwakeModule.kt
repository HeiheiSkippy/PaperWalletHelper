package io.github.heiheiskippy.paperwallethelper

import android.view.WindowManager
import io.github.heiheiskippy.paperwallethelper.specs.NativeKeepAwakeSpec
import com.facebook.react.bridge.ReactApplicationContext

class KeepAwakeModule(reactContext: ReactApplicationContext) : NativeKeepAwakeSpec(reactContext) {

  override fun getName(): String = NAME

  override fun set(on: Boolean) {
    val activity = currentActivity ?: return
    activity.runOnUiThread {
      if (on) {
        activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      } else {
        activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
    }
  }

  companion object {
    const val NAME = "KeepAwake"
  }
}
