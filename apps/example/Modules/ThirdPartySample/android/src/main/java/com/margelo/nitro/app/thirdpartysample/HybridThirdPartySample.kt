package com.margelo.nitro.app.thirdpartysample

class HybridThirdPartySample : HybridThirdPartySampleSpec() {
  override fun getMessage(): String = "Hello from ThirdPartySample"

  companion object : HybridThirdPartySampleSpec.Companion {
    override fun constructor() = HybridThirdPartySample()
  }
}
