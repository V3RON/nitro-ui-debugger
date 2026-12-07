// Replays the TypeScript link's transcripts (test/link-fixtures/transcripts.ts): each side gets the
// same inputs and must send the same frames, in the same order.
#include "link_support.hpp"

using namespace test;

namespace {

struct Step {
  int line = 0;
  std::string side;
  std::string op;
  std::vector<std::string> tx;
  std::vector<std::string> ev;
  std::vector<std::string> log;
};

struct Scenario {
  std::string name;
  std::vector<Step> steps;
};

std::vector<Scenario> parse(const std::string& text) {
  std::vector<Scenario> scenarios;
  std::istringstream lines(text);
  std::string line;
  int number = 0;
  while (std::getline(lines, line)) {
    number++;
    if (line.starts_with("scenario ")) {
      scenarios.push_back(Scenario{line.substr(9), {}});
    } else if (line.starts_with("= tx ")) {
      scenarios.back().steps.back().tx.push_back(line.substr(5));
    } else if (line.starts_with("= ev ")) {
      scenarios.back().steps.back().ev.push_back(line.substr(5));
    } else if (line.starts_with("= log ")) {
      scenarios.back().steps.back().log.push_back(line.substr(6));
    } else {
      scenarios.back().steps.push_back(Step{number, line.substr(0, 1), line.substr(2), {}, {}, {}});
    }
  }
  return scenarios;
}

struct Side {
  PureLink pure;
  std::map<std::string, std::shared_ptr<wire::Stream>> channels;
  std::vector<std::string> events;

  explicit Side(const std::string& name) : pure(name, name == "w") {}

  wire::Stream& channel(const std::string& id) {
    CHECK(channels.contains(id));
    return *channels[id];
  }

  Channel::Done done(const std::string& op) {
    return [this, op](std::optional<ChannelError> error) {
      events.push_back("done " + op + " " + (error ? std::string(channelErrorName(*error)) : "ok"));
    };
  }

  void write(const std::string& id, const std::string& op, size_t length, int fill) {
    channel(id).write(std::vector<uint8_t>(length, static_cast<uint8_t>(fill)), done(op));
  }

  void apply(const std::string& line) {
    std::istringstream words(line);
    std::string op, a, b;
    words >> op;
    if (op == "open") {
      words >> a;
      pure.link->open([this, a](std::shared_ptr<wire::Stream> stream) {
        if (!stream) return events.push_back("opened " + a + " closed");
        channels[stream->id] = stream;
        events.push_back("opened " + a + " " + stream->id);
      });
    } else if (op == "accept") {
      words >> a;
      if (auto stream = pure.link->accept(a)) {
        channels[a] = stream;
        events.push_back("accepted " + a);
      } else {
        events.push_back("refused " + a);
      }
    } else if (op == "write") {
      size_t length = 0;
      int fill = 0;
      words >> a >> b >> length >> fill;
      write(a, b, length, fill);
    } else if (op == "burst") {
      size_t length = 0, count = 0, size = 0;
      std::string other;
      words >> a >> b >> length >> count >> size >> other;
      write(a, b, length, 7);
      if (other != "-") write(other, b + "x", length, 8);
      for (size_t i = 0; i < count; i++) pure.link->text(std::string(size, 'x'));
    } else if (op == "end") {
      words >> a >> b;
      channel(a).end(done(b));
    } else if (op == "wait") {
      words >> a >> b;
      channel(a).whenCredit(done(b));
    } else if (op == "credit") {
      words >> a;
      events.push_back("credit " + a + " " + std::to_string(channel(a).credit()));
    } else if (op == "abort") {
      words >> a;
      channel(a).abort();
    } else if (op == "read") {
      words >> a >> b;
      channel(a).read([this, b](ChannelRead read) {
        if (read.error) return events.push_back("read " + b + " error " + std::string(channelErrorName(*read.error)));
        if (read.end) return events.push_back("read " + b + " end");
        events.push_back("read " + b + " data " + std::to_string(read.bytes.size()) + " " + fnv1a(read.bytes));
      });
    } else if (op == "stop") {
      words >> a;
      channel(a).stop();
    } else if (op == "text") {
      pure.link->text(line.substr(5));
    } else if (op == "recv") {
      words >> a;
      if (a == "bin") {
        words >> b;
        pure.receive(fromHex(b));
      } else {
        uint32_t number = 0;
        size_t length = 0;
        int fill = 0;
        words >> number >> length >> fill;
        pure.receive(dataFrame(number, length, static_cast<uint8_t>(fill)));
      }
    } else if (op == "pong") {
      words >> a; // may be empty
      pure.link->pong(a);
    } else if (op == "advance") {
      long long ms = 0;
      words >> ms;
      pure.advance(std::chrono::milliseconds(ms));
    } else if (op == "close") {
      pure.link->close();
    } else if (op == "unsent") {
      events.push_back("unsent " + std::to_string(pure.link->unsentBytes()));
    } else {
      CHECK(!"unknown op in the transcript");
    }
  }
};

void expectSame(const Scenario& scenario, const Step& step, const char* what, const std::vector<std::string>& actual,
                const std::vector<std::string>& expected) {
  if (actual == expected) return;
  std::fprintf(stderr, "transcripts.txt:%d (%s): %s %.100s: different %s\n", step.line, scenario.name.c_str(),
               step.side.c_str(), step.op.c_str(), what);
  CHECK_EQ(actual, expected);
  CHECK(actual.size() == expected.size());
  CHECK(actual == expected);
}

} // namespace

TEST(the_link_replays_the_typescript_transcripts) {
  const auto scenarios = parse(fixture("transcripts.txt"));
  CHECK_EQ(scenarios.size(), 17u);
  size_t frames = 0;
  for (const Scenario& scenario : scenarios) {
    Side dialing("w");
    Side accepting("g");
    for (const Step& step : scenario.steps) {
      Side& side = step.side == "w" ? dialing : accepting;
      side.apply(step.op);
      const auto tx = side.pure.sent();
      expectSame(scenario, step, "frames", tx, step.tx);
      frames += tx.size();
      // The order of callbacks against each other is the runtime's own; their content is not.
      auto events = std::exchange(side.events, {});
      auto expected = step.ev;
      std::sort(events.begin(), events.end());
      std::sort(expected.begin(), expected.end());
      expectSame(scenario, step, "events", events, expected);
      expectSame(scenario, step, "warnings", std::exchange(side.pure.warnings, {}), step.log);
    }
  }
  std::fprintf(stderr, "    %zu scenarios, %zu messages identical\n", scenarios.size(), frames);
}
