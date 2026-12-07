internal import NitroModules

final class HybridSampleSwiftKotlin: HybridSampleSwiftKotlinSpec {
  override init() throws {
    try super.init()
    SampleDomain.register()
  }

  func getMessage() throws -> String {
    return "Hello from SampleSwiftKotlin"
  }
}
