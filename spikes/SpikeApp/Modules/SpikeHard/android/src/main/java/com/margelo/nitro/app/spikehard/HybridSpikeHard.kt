package com.margelo.nitro.app.spikehard

class HybridSpikeHard : HybridSpikeHardSpec() {
  override fun getMessage(): String = "Hello from SpikeHard"

  companion object : HybridSpikeHardSpec.Companion {
    override fun constructor() = HybridSpikeHard()
  }
}
