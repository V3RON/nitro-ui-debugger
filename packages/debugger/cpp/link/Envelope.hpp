// The binary envelope (SPEC §5.4), byte for byte packages/link/src/link/envelope.ts.
// Wire format: [type u8][channel number u32 big-endian][payload].
#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace nitrodebugger::wire {

inline constexpr size_t kKiB = 1024;
inline constexpr size_t kMaxDataBytes = 64 * kKiB;
inline constexpr size_t kChannelWindow = 4 * kKiB * kKiB;
inline constexpr uint32_t kMaxChannelNumber = 0xffffffffu;
inline constexpr size_t kHeaderBytes = 5;

enum class EnvelopeType : uint8_t { Open = 1, Data = 2, End = 3, Stop = 4, Credit = 5, Reset = 6 };
enum class ResetReason : uint8_t { Aborted = 1, Stalled = 2, NotAccepted = 3, Invalid = 4 };

/** A view into the frame it was parsed from. */
struct Envelope {
  /** The raw byte, which may be no EnvelopeType. */
  uint8_t type = 0;
  uint32_t number = 0;
  const uint8_t* payload = nullptr;
  size_t length = 0;
};

inline void putU32(uint8_t* at, uint32_t value) {
  at[0] = static_cast<uint8_t>(value >> 24);
  at[1] = static_cast<uint8_t>(value >> 16);
  at[2] = static_cast<uint8_t>(value >> 8);
  at[3] = static_cast<uint8_t>(value);
}

inline uint32_t getU32(const uint8_t* at) {
  return (static_cast<uint32_t>(at[0]) << 24) | (static_cast<uint32_t>(at[1]) << 16) |
         (static_cast<uint32_t>(at[2]) << 8) | static_cast<uint32_t>(at[3]);
}

inline std::vector<uint8_t> encodeEnvelope(EnvelopeType type, uint32_t number, const uint8_t* payload = nullptr,
                                           size_t length = 0) {
  std::vector<uint8_t> bytes;
  bytes.reserve(kHeaderBytes + length);
  bytes.resize(kHeaderBytes);
  bytes[0] = static_cast<uint8_t>(type);
  putU32(bytes.data() + 1, number);
  if (length > 0) bytes.insert(bytes.end(), payload, payload + length);
  return bytes;
}

inline std::vector<uint8_t> encodeCredit(uint32_t number, uint32_t amount) {
  uint8_t payload[4];
  putU32(payload, amount);
  return encodeEnvelope(EnvelopeType::Credit, number, payload, sizeof(payload));
}

inline std::vector<uint8_t> encodeReset(uint32_t number, ResetReason reason) {
  const auto code = static_cast<uint8_t>(reason);
  return encodeEnvelope(EnvelopeType::Reset, number, &code, 1);
}

inline std::optional<Envelope> parseEnvelope(const uint8_t* bytes, size_t length) {
  if (length < kHeaderBytes) return std::nullopt;
  return Envelope{bytes[0], getU32(bytes + 1), bytes + kHeaderBytes, length - kHeaderBytes};
}

inline bool isEnvelopeType(uint8_t type) {
  return type >= static_cast<uint8_t>(EnvelopeType::Open) && type <= static_cast<uint8_t>(EnvelopeType::Reset);
}

inline std::optional<uint32_t> parseCredit(const uint8_t* payload, size_t length) {
  if (length != 4) return std::nullopt;
  return getU32(payload);
}

/** Only the first byte counts, as in envelope.ts. */
inline std::optional<ResetReason> parseResetReason(const uint8_t* payload, size_t length) {
  if (length < 1 || payload[0] < 1 || payload[0] > 4) return std::nullopt;
  return static_cast<ResetReason>(payload[0]);
}

/** `[A-Za-z0-9-]{1,32}`. A byte above 0x7f never matches, as after UTF-8 decoding. */
inline std::optional<std::string> parseChannelId(const uint8_t* payload, size_t length) {
  if (length < 1 || length > 32) return std::nullopt;
  for (size_t i = 0; i < length; i++) {
    const uint8_t c = payload[i];
    const bool allowed =
        (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-';
    if (!allowed) return std::nullopt;
  }
  return std::string(reinterpret_cast<const char*>(payload), length);
}

inline bool isChannelId(const std::string& id) {
  return parseChannelId(reinterpret_cast<const uint8_t*>(id.data()), id.size()).has_value();
}

} // namespace nitrodebugger::wire
