package io.github.heiheiskippy.paperwallethelper

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import io.github.heiheiskippy.paperwallethelper.specs.NativeCopyTextSpec
import com.facebook.react.bridge.ReactApplicationContext

class CopyTextModule(reactContext: ReactApplicationContext) : NativeCopyTextSpec(reactContext) {

  override fun getName(): String = NAME

  override fun copy(text: String) {
    val manager = reactApplicationContext.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    manager.setPrimaryClip(ClipData.newPlainText(null, text))
  }

  override fun paste(after: Double): String {
    val manager = reactApplicationContext.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    val copied = manager.primaryClipDescription?.timestamp ?: return ""
    if (copied <= after) return ""
    val clip = manager.primaryClip ?: return ""
    return if (clip.itemCount > 0) clip.getItemAt(0).text?.take(MAX_PASTE)?.toString() ?: "" else ""
  }

  companion object {
    const val NAME = "CopyText"
    private const val MAX_PASTE = 200 // an address, with room to spare
  }
}
