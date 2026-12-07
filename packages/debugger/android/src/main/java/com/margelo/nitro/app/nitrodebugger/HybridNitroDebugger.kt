package com.margelo.nitro.app.nitrodebugger

class HybridNitroDebugger : HybridNitroDebuggerSpec() {
  override fun getMessage(): String = "Hello from NitroDebugger"

  companion object : HybridNitroDebuggerSpec.Companion {
    override fun constructor() = HybridNitroDebugger()
  }
}
