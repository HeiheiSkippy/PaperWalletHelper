package io.github.heiheiskippy.paperwallethelper

import android.app.Activity
import java.lang.ref.WeakReference

// One authentication prompt at a time for the whole app. Several prompts in
// one activity share one callback slot, so a second prompt could take the
// first one's result. Main thread only.
object PromptSlot {
  private var owner: Any? = null
  private var host: WeakReference<Activity>? = null

  // A holder whose activity was closed for good can no longer get a callback
  // and is dropped. One destroyed for a configuration change is not: its
  // prompt may carry on in the new activity.
  fun take(who: Any, activity: Activity): Boolean {
    val held = host?.get()
    val gone = held == null || (held.isDestroyed && !held.isChangingConfigurations)
    if (owner != null && !gone) {
      return false
    }
    owner = who
    host = WeakReference(activity)
    return true
  }

  fun free(who: Any) {
    if (owner === who) {
      owner = null
      host = null
    }
  }

  fun holds(who: Any): Boolean = owner === who
}
