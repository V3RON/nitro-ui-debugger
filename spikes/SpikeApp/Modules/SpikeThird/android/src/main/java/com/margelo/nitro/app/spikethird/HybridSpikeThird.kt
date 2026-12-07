package com.margelo.nitro.app.spikethird

class HybridSpikeThird : HybridSpikeThirdSpec() {
  override fun getMessage(): String = "Hello from SpikeThird"

  companion object : HybridSpikeThirdSpec.Companion {
    override fun constructor() = HybridSpikeThird()
  }
}
