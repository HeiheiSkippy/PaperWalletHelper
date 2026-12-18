package io.github.heiheiskippy.paperwallethelper

import android.os.Build
import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class AppPackage : BaseReactPackage() {

  // Only the online app keeps collect sets.
  private val collectStore =
    BuildConfig.FLAVOR == "broadcaster" && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R

  override fun getModule(
    name: String,
    reactContext: ReactApplicationContext,
  ): NativeModule? =
    when (name) {
      SettingsStoreModule.NAME -> SettingsStoreModule(reactContext)
      AppLockModule.NAME -> AppLockModule(reactContext)
      CopyTextModule.NAME -> CopyTextModule(reactContext)
      KeepAwakeModule.NAME -> KeepAwakeModule(reactContext)
      CollectStoreModule.NAME ->
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && BuildConfig.FLAVOR == "broadcaster") {
          CollectStoreModule(reactContext)
        } else {
          null
        }
      else -> null
    }

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(
      SettingsStoreModule.NAME to turboModuleInfo(SettingsStoreModule.NAME),
      AppLockModule.NAME to turboModuleInfo(AppLockModule.NAME),
      CopyTextModule.NAME to turboModuleInfo(CopyTextModule.NAME),
      KeepAwakeModule.NAME to turboModuleInfo(KeepAwakeModule.NAME),
    ) + if (collectStore) mapOf(CollectStoreModule.NAME to turboModuleInfo(CollectStoreModule.NAME)) else emptyMap()
  }

  override fun createViewManagers(reactContext: ReactApplicationContext) =
    listOf(QrScannerViewManager())

  private fun turboModuleInfo(name: String) =
    ReactModuleInfo(
      name,
      name,
      false, // canOverrideExistingModule
      false, // needsEagerInit
      false, // isCxxModule
      true, // isTurboModule
    )
}
