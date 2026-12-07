package com.margelo.nitro.app.sampleswiftkotlin

class HybridSampleSwiftKotlin : HybridSampleSwiftKotlinSpec() {
  init {
    SampleDomain.register()
  }

  override fun getMessage(): String = "Hello from SampleSwiftKotlin"

  companion object : HybridSampleSwiftKotlinSpec.Companion {
    override fun constructor() = HybridSampleSwiftKotlin()
  }
}
