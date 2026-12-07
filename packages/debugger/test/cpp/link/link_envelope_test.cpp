// The 335 golden vectors of the TypeScript envelope.
#include "link_support.hpp"

#include "core/NdYyjson.hpp"

using namespace test;

namespace {

std::string text(yyjson_val* object, const char* key) {
  yyjson_val* value = yyjson_obj_get(object, key);
  CHECK(yyjson_is_str(value));
  return std::string(yyjson_get_str(value), yyjson_get_len(value));
}

uint32_t number(yyjson_val* object, const char* key) {
  yyjson_val* value = yyjson_obj_get(object, key);
  CHECK(yyjson_is_uint(value));
  return static_cast<uint32_t>(yyjson_get_uint(value));
}

bool matches(yyjson_val* vector) {
  const std::string fn = text(vector, "fn");
  yyjson_val* result = yyjson_obj_get(vector, "result");
  const auto hexOf = [](const std::vector<uint8_t>& bytes) { return toHex(bytes.data(), bytes.size()); };
  if (fn == "encodeEnvelope") {
    const auto payload = fromHex(text(vector, "payloadHex"));
    const auto type = static_cast<wire::EnvelopeType>(number(vector, "type"));
    return hexOf(wire::encodeEnvelope(type, number(vector, "number"), payload.data(), payload.size())) ==
           text(vector, "bytesHex");
  }
  if (fn == "encodeCredit") {
    return hexOf(wire::encodeCredit(number(vector, "number"), number(vector, "amount"))) == text(vector, "bytesHex");
  }
  if (fn == "encodeReset") {
    const std::string name = text(vector, "reason");
    for (uint8_t code = 1; code <= 4; code++) {
      const char* const names[] = {"aborted", "stalled", "not-accepted", "invalid"};
      if (name != names[code - 1]) continue;
      return hexOf(wire::encodeReset(number(vector, "number"), static_cast<wire::ResetReason>(code))) ==
             text(vector, "bytesHex");
    }
    return false;
  }
  if (fn == "parseEnvelope") {
    const auto input = fromHex(text(vector, "inputHex"));
    const auto parsed = wire::parseEnvelope(input.data(), input.size());
    if (!parsed) return yyjson_is_null(result);
    return yyjson_is_obj(result) && parsed->type == number(result, "type") && parsed->number == number(result, "number") &&
           toHex(parsed->payload, parsed->length) == text(result, "payloadHex");
  }
  if (fn == "isEnvelopeType") {
    return wire::isEnvelopeType(static_cast<uint8_t>(number(vector, "type"))) == yyjson_get_bool(result);
  }
  const auto payload = fromHex(text(vector, "payloadHex"));
  if (fn == "parseCredit") {
    const auto credit = wire::parseCredit(payload.data(), payload.size());
    return credit ? yyjson_is_uint(result) && yyjson_get_uint(result) == *credit : yyjson_is_null(result);
  }
  if (fn == "parseResetReason") {
    const auto reason = wire::parseResetReason(payload.data(), payload.size());
    if (!reason) return yyjson_is_null(result);
    const char* const names[] = {"aborted", "stalled", "not-accepted", "invalid"};
    return yyjson_is_str(result) && std::string(yyjson_get_str(result)) == names[static_cast<uint8_t>(*reason) - 1];
  }
  if (fn == "parseChannelId") {
    const auto id = wire::parseChannelId(payload.data(), payload.size());
    return id ? yyjson_is_str(result) && std::string(yyjson_get_str(result)) == *id : yyjson_is_null(result);
  }
  return false;
}

} // namespace

TEST(the_envelope_matches_the_335_golden_vectors) {
  const std::string json = fixture("golden.json");
  yyjson_doc* document = yyjson_read(json.data(), json.size(), 0);
  CHECK(document != nullptr);
  yyjson_val* vectors = yyjson_doc_get_root(document);
  size_t index = 0;
  size_t count = 0;
  size_t passed = 0;
  yyjson_val* vector = nullptr;
  yyjson_arr_foreach(vectors, index, count, vector) {
    if (matches(vector)) {
      passed++;
    } else {
      std::fprintf(stderr, "    vector %zu differs: %s\n", index, text(vector, "fn").c_str());
    }
  }
  std::fprintf(stderr, "    %zu/%zu golden vectors\n", passed, count);
  yyjson_doc_free(document);
  CHECK_EQ(count, 335u);
  CHECK_EQ(passed, count);
}

TEST(the_constants_are_the_typescript_link_s) {
  CHECK_EQ(wire::kMaxDataBytes, 65536u);
  CHECK_EQ(wire::kChannelWindow, 4u * 1024 * 1024);
  CHECK_EQ(wire::kOpenLimit, 64u);
  CHECK_EQ(wire::kUnsentMark, 256u * 1024);
  CHECK_EQ(wire::kPriorityShare, 64u * 1024);
  CHECK_EQ(wire::kAcceptWait.count(), 30'000);
  CHECK_EQ(wire::kStallWait.count(), 60'000);
}
