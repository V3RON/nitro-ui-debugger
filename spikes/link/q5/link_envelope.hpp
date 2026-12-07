// Q5: the link envelope (simlock e2a48daa src/link/envelope.ts) in standalone C++17, no deps.
// Wire format: [type u8][channel number u32 big-endian][payload]. CREDIT payload: u32 BE amount.
// RESET payload: one reason byte. OPEN payload: the channel id, [A-Za-z0-9-]{1,32}.
#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace linkwire {

constexpr std::size_t kKiB = 1024;
constexpr std::size_t kMaxDataBytes = 64 * kKiB;
constexpr std::uint32_t kChannelWindow = 4 * kKiB * kKiB;
constexpr std::uint32_t kMaxChannelNumber = 0xffffffffu;
constexpr std::size_t kHeaderBytes = 5;

enum class EnvelopeType : std::uint8_t { Open = 1, Data = 2, End = 3, Stop = 4, Credit = 5, Reset = 6 };
enum class ResetReason : std::uint8_t { Aborted = 1, Stalled = 2, NotAccepted = 3, Invalid = 4 };

struct ParsedEnvelope {
  std::uint8_t type;  // raw byte: may be outside EnvelopeType; check with isEnvelopeType
  std::uint32_t number;
  std::vector<std::uint8_t> payload;
};

inline void putU32(std::uint8_t* at, std::uint32_t v) {
  at[0] = static_cast<std::uint8_t>(v >> 24);
  at[1] = static_cast<std::uint8_t>(v >> 16);
  at[2] = static_cast<std::uint8_t>(v >> 8);
  at[3] = static_cast<std::uint8_t>(v);
}

inline std::uint32_t getU32(const std::uint8_t* at) {
  return (static_cast<std::uint32_t>(at[0]) << 24) | (static_cast<std::uint32_t>(at[1]) << 16) |
         (static_cast<std::uint32_t>(at[2]) << 8) | static_cast<std::uint32_t>(at[3]);
}

inline std::vector<std::uint8_t> encodeEnvelope(EnvelopeType type, std::uint32_t number,
                                                const std::uint8_t* payload = nullptr,
                                                std::size_t length = 0) {
  std::vector<std::uint8_t> bytes(kHeaderBytes + length);
  bytes[0] = static_cast<std::uint8_t>(type);
  putU32(bytes.data() + 1, number);
  for (std::size_t i = 0; i < length; ++i) bytes[kHeaderBytes + i] = payload[i];
  return bytes;
}

inline std::vector<std::uint8_t> encodeCredit(std::uint32_t number, std::uint32_t amount) {
  std::uint8_t payload[4];
  putU32(payload, amount);
  return encodeEnvelope(EnvelopeType::Credit, number, payload, 4);
}

inline std::vector<std::uint8_t> encodeReset(std::uint32_t number, ResetReason reason) {
  const std::uint8_t code = static_cast<std::uint8_t>(reason);
  return encodeEnvelope(EnvelopeType::Reset, number, &code, 1);
}

inline std::optional<ParsedEnvelope> parseEnvelope(const std::uint8_t* bytes, std::size_t length) {
  if (length < kHeaderBytes) return std::nullopt;
  return ParsedEnvelope{bytes[0], getU32(bytes + 1),
                        std::vector<std::uint8_t>(bytes + kHeaderBytes, bytes + length)};
}

inline bool isEnvelopeType(std::uint8_t type) {
  return type >= static_cast<std::uint8_t>(EnvelopeType::Open) &&
         type <= static_cast<std::uint8_t>(EnvelopeType::Reset);
}

inline std::optional<std::uint32_t> parseCredit(const std::uint8_t* payload, std::size_t length) {
  if (length != 4) return std::nullopt;
  return getU32(payload);
}

// Only the first byte counts; extra bytes are ignored (as in envelope.ts).
inline std::optional<ResetReason> parseResetReason(const std::uint8_t* payload, std::size_t length) {
  if (length < 1) return std::nullopt;
  const std::uint8_t code = payload[0];
  if (code < 1 || code > 4) return std::nullopt;
  return static_cast<ResetReason>(code);
}

inline const char* resetReasonName(ResetReason reason) {
  switch (reason) {
    case ResetReason::Aborted: return "aborted";
    case ResetReason::Stalled: return "stalled";
    case ResetReason::NotAccepted: return "not-accepted";
    case ResetReason::Invalid: return "invalid";
  }
  return "";
}

inline std::optional<ResetReason> resetReasonFromName(const std::string& name) {
  for (std::uint8_t c = 1; c <= 4; ++c) {
    if (name == resetReasonName(static_cast<ResetReason>(c))) return static_cast<ResetReason>(c);
  }
  return std::nullopt;
}

// OPEN payload -> channel id. envelope.ts decodes UTF-8 then tests /^[A-Za-z0-9-]{1,32}$/; any
// byte >= 0x80 decodes to a non-ASCII character, so a byte-wise check is equivalent.
inline std::optional<std::string> parseChannelId(const std::uint8_t* payload, std::size_t length) {
  if (length < 1 || length > 32) return std::nullopt;
  for (std::size_t i = 0; i < length; ++i) {
    const std::uint8_t c = payload[i];
    const bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-';
    if (!ok) return std::nullopt;
  }
  return std::string(reinterpret_cast<const char*>(payload), length);
}

}  // namespace linkwire
