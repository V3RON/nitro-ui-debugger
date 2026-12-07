// Q5 step 2: run every golden vector (q5/golden.json, made by gen-golden.ts from the TS
// envelope.ts) through link_envelope.hpp and compare byte for byte.
// Build: clang++ -std=c++17 -Wall -Wextra -O2 -o q5/check_golden q5/check_golden.cpp
// Run:   ./q5/check_golden q5/golden.json
#include <cstdio>
#include <fstream>
#include <map>
#include <memory>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#include "link_envelope.hpp"

using namespace linkwire;

// ---- a minimal JSON reader: objects, arrays, strings (with \uXXXX), numbers, true/false/null ----
struct Json {
  enum Kind { Null, Bool, Number, String, Array, Object } kind = Null;
  bool b = false;
  double n = 0;
  std::string s;
  std::vector<Json> a;
  std::map<std::string, Json> o;
  const Json& operator[](const std::string& k) const {
    auto it = o.find(k);
    if (it == o.end()) throw std::runtime_error("missing key " + k);
    return it->second;
  }
};

class Parser {
 public:
  explicit Parser(const std::string& text) : t_(text) {}
  Json parse() {
    Json v = value();
    ws();
    if (i_ != t_.size()) throw std::runtime_error("trailing data");
    return v;
  }

 private:
  const std::string& t_;
  std::size_t i_ = 0;
  void ws() {
    while (i_ < t_.size() && (t_[i_] == ' ' || t_[i_] == '\n' || t_[i_] == '\r' || t_[i_] == '\t')) ++i_;
  }
  char peek() {
    ws();
    if (i_ >= t_.size()) throw std::runtime_error("unexpected end");
    return t_[i_];
  }
  void expect(char c) {
    if (peek() != c) throw std::runtime_error(std::string("expected ") + c);
    ++i_;
  }
  static void utf8(std::string& out, unsigned cp) {
    if (cp < 0x80) out += static_cast<char>(cp);
    else if (cp < 0x800) { out += static_cast<char>(0xc0 | (cp >> 6)); out += static_cast<char>(0x80 | (cp & 0x3f)); }
    else { out += static_cast<char>(0xe0 | (cp >> 12)); out += static_cast<char>(0x80 | ((cp >> 6) & 0x3f)); out += static_cast<char>(0x80 | (cp & 0x3f)); }
  }
  std::string str() {
    expect('"');
    std::string out;
    while (t_.at(i_) != '"') {
      char c = t_[i_++];
      if (c != '\\') { out += c; continue; }
      char e = t_.at(i_++);
      switch (e) {
        case 'n': out += '\n'; break;
        case 't': out += '\t'; break;
        case 'r': out += '\r'; break;
        case 'b': out += '\b'; break;
        case 'f': out += '\f'; break;
        case 'u': utf8(out, static_cast<unsigned>(std::stoul(t_.substr(i_, 4), nullptr, 16))); i_ += 4; break;
        default: out += e;
      }
    }
    ++i_;
    return out;
  }
  Json value() {
    Json v;
    char c = peek();
    if (c == '{') {
      v.kind = Json::Object;
      ++i_;
      if (peek() == '}') { ++i_; return v; }
      for (;;) {
        std::string k = str();
        expect(':');
        v.o[k] = value();
        if (peek() == ',') { ++i_; continue; }
        expect('}');
        return v;
      }
    }
    if (c == '[') {
      v.kind = Json::Array;
      ++i_;
      if (peek() == ']') { ++i_; return v; }
      for (;;) {
        v.a.push_back(value());
        if (peek() == ',') { ++i_; continue; }
        expect(']');
        return v;
      }
    }
    if (c == '"') { v.kind = Json::String; v.s = str(); return v; }
    if (t_.compare(i_, 4, "null") == 0) { i_ += 4; return v; }
    if (t_.compare(i_, 4, "true") == 0) { i_ += 4; v.kind = Json::Bool; v.b = true; return v; }
    if (t_.compare(i_, 5, "false") == 0) { i_ += 5; v.kind = Json::Bool; return v; }
    std::size_t used = 0;
    v.kind = Json::Number;
    v.n = std::stod(t_.substr(i_, 32), &used);
    i_ += used;
    return v;
  }
};

static std::vector<std::uint8_t> unhex(const std::string& h) {
  std::vector<std::uint8_t> out(h.size() / 2);
  for (std::size_t i = 0; i < out.size(); ++i) out[i] = static_cast<std::uint8_t>(std::stoul(h.substr(i * 2, 2), nullptr, 16));
  return out;
}

static std::string hex(const std::vector<std::uint8_t>& b) {
  static const char* d = "0123456789abcdef";
  std::string out;
  out.reserve(b.size() * 2);
  for (auto x : b) { out += d[x >> 4]; out += d[x & 15]; }
  return out;
}

static std::uint32_t u32(const Json& j) { return static_cast<std::uint32_t>(j.n); }

int main(int argc, char** argv) {
  const char* path = argc > 1 ? argv[1] : "golden.json";
  std::ifstream f(path, std::ios::binary);
  if (!f) { std::fprintf(stderr, "cannot open %s\n", path); return 2; }
  std::stringstream ss;
  ss << f.rdbuf();
  const std::string text = ss.str();
  const Json cases = Parser(text).parse();

  std::map<std::string, std::pair<int, int>> tally;  // fn -> (pass, fail)
  int index = 0;
  for (const Json& c : cases.a) {
    const std::string fn = c["fn"].s;
    std::string want, got;
    if (fn == "encodeEnvelope") {
      auto p = unhex(c["payloadHex"].s);
      want = c["bytesHex"].s;
      got = hex(encodeEnvelope(static_cast<EnvelopeType>(u32(c["type"])), u32(c["number"]), p.data(), p.size()));
    } else if (fn == "encodeCredit") {
      want = c["bytesHex"].s;
      got = hex(encodeCredit(u32(c["number"]), u32(c["amount"])));
    } else if (fn == "encodeReset") {
      want = c["bytesHex"].s;
      got = hex(encodeReset(u32(c["number"]), *resetReasonFromName(c["reason"].s)));
    } else if (fn == "parseEnvelope") {
      auto in = unhex(c["inputHex"].s);
      const Json& r = c["result"];
      want = r.kind == Json::Null ? "null" : std::to_string(u32(r["type"])) + "/" + std::to_string(u32(r["number"])) + "/" + r["payloadHex"].s;
      auto p = parseEnvelope(in.data(), in.size());
      got = !p ? "null" : std::to_string(p->type) + "/" + std::to_string(p->number) + "/" + hex(p->payload);
    } else if (fn == "parseCredit") {
      auto in = unhex(c["payloadHex"].s);
      const Json& r = c["result"];
      want = r.kind == Json::Null ? "null" : std::to_string(u32(r));
      auto p = parseCredit(in.data(), in.size());
      got = !p ? "null" : std::to_string(*p);
    } else if (fn == "parseResetReason") {
      auto in = unhex(c["payloadHex"].s);
      const Json& r = c["result"];
      want = r.kind == Json::Null ? "null" : r.s;
      auto p = parseResetReason(in.data(), in.size());
      got = !p ? "null" : resetReasonName(*p);
    } else if (fn == "isEnvelopeType") {
      want = c["result"].b ? "true" : "false";
      got = isEnvelopeType(static_cast<std::uint8_t>(u32(c["type"]))) ? "true" : "false";
    } else if (fn == "parseChannelId") {
      auto in = unhex(c["payloadHex"].s);
      const Json& r = c["result"];
      want = r.kind == Json::Null ? "null" : r.s;
      auto p = parseChannelId(in.data(), in.size());
      got = !p ? "null" : *p;
    } else {
      std::fprintf(stderr, "unknown fn %s\n", fn.c_str());
      return 2;
    }
    auto& t = tally[fn];
    if (want == got) ++t.first;
    else {
      ++t.second;
      std::fprintf(stderr, "FAIL #%d %s\n  want %.120s\n  got  %.120s\n", index, fn.c_str(), want.c_str(), got.c_str());
    }
    ++index;
  }
  int pass = 0, fail = 0;
  for (auto& [fn, t] : tally) {
    std::printf("%-18s pass %3d fail %d\n", fn.c_str(), t.first, t.second);
    pass += t.first;
    fail += t.second;
  }
  std::printf("TOTAL %d cases: %d pass, %d fail\n", pass + fail, pass, fail);
  return fail == 0 ? 0 : 1;
}
