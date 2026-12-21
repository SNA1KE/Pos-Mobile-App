package com.posmobileapp.device

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class NativePosDevicePackage : BaseReactPackage() {
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? =
    if (name == NativePosDeviceModule.NAME) NativePosDeviceModule(reactContext) else null

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(
      NativePosDeviceModule.NAME to ReactModuleInfo(
        NativePosDeviceModule.NAME, NativePosDeviceModule.NAME,
        false, false, false, true,
      ),
    )
  }
}
