#include "nd_config.h"

#if NITRO_DEBUGGER_ENABLED

#include "Hello.hpp"

#include "Json.hpp"
#include "Types.hpp"

namespace nitrodebugger {
namespace {

/** `[{"name":…,"version":…}]` */
std::string domainList(const std::vector<DomainInfo>& domains) {
  std::vector<std::string> items;
  items.reserve(domains.size());
  for (const auto& domain : domains) {
    items.push_back(json::Object().string("name", domain.name).number("version", domain.version).str());
  }
  return json::array(items);
}

} // namespace

std::string buildHello(const std::string& connectionId, const std::string& processId, const Identity& identity,
                       const std::vector<DomainInfo>& nativeDomains) {
  json::Object device;
  device.string("platform", identity.platform)
      .string("appId", identity.appId)
      .string("stableId", identity.stableId)
      .string("name", identity.name)
      .string("model", identity.model)
      .string("osVersion", identity.osVersion);
  if (identity.simulatorUdid) device.string("simulatorUdid", *identity.simulatorUdid);
  if (identity.avdName) device.string("avdName", *identity.avdName);
  device.number("pid", identity.pid);

  json::Object params;
  params.number("protocol", kProtocolVersion)
      .number("link", kLinkVersion)
      .string("connectionId", connectionId)
      .string("processId", processId)
      .raw("identity", device.str())
      .raw("domains", domainList(nativeDomains));
  return json::event("Device.hello", params.str());
}

} // namespace nitrodebugger

#endif
