// `Device.hello`, the first message on every socket (SPEC §5.3).
#pragma once

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace nitrodebugger {

/** What the platform reports about the device and the app (SPEC §4.2). */
struct Identity {
  std::string platform; // "ios" or "android"
  std::string appId;
  std::string stableId;
  std::string name;
  std::string model;
  std::string osVersion;
  std::optional<std::string> simulatorUdid;
  std::optional<std::string> avdName;
  int64_t pid = 0;
};

struct DomainInfo {
  std::string name;
  int version = 1;
};

/** `[{"name":…,"version":…}]` */
std::string domainList(const std::vector<DomainInfo>& domains);

std::string buildHello(const std::string& connectionId, const std::string& processId, const Identity& identity,
                       const std::vector<DomainInfo>& nativeDomains);

} // namespace nitrodebugger
