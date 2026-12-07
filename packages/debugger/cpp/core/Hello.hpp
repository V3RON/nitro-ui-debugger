#pragma once

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace nitrodebugger {

struct Identity {
  std::string platform;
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

std::string buildHello(const std::string& connectionId, const std::string& processId, const Identity& identity,
                       const std::vector<DomainInfo>& nativeDomains);

}
