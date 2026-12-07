// The device side of the host bridge test (test/link-fixtures/bridge.test.ts): the real core, link
// and JS session, on a minimal WebSocket client, serving the `Bridge` and `BridgeJs` domains.
//
//   bridge <port> [--local-buffer-acks]
//
// `--local-buffer-acks` is a broken platform on purpose: it reports a ping answered as soon as the
// bytes before it left for the socket, which is what counting only the local buffer would say.
#include "link/DeviceLink.hpp"
#include "session/JsSession.hpp"

#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <unistd.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <csignal>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

using namespace nitrodebugger;

namespace {

enum Opcode : uint8_t { kText = 1, kBinary = 2, kClose = 8, kPing = 9, kPong = 10 };

[[noreturn]] void die(const char* what) {
  std::fprintf(stderr, "bridge: %s\n", what);
  std::_Exit(1);
}

bool writeAll(int fd, const uint8_t* bytes, size_t length) {
  while (length > 0) {
    const ssize_t written = ::send(fd, bytes, length, 0);
    if (written <= 0) return false;
    bytes += written;
    length -= static_cast<size_t>(written);
  }
  return true;
}

bool readAll(int fd, uint8_t* bytes, size_t length) {
  while (length > 0) {
    const ssize_t got = ::recv(fd, bytes, length, 0);
    if (got <= 0) return false;
    bytes += got;
    length -= static_cast<size_t>(got);
  }
  return true;
}

/** A WebSocket as a Transport: queued by any thread, written by one. */
class Socket : public Transport {
public:
  Socket(int fd, Core& core, bool localBufferAcks) : _fd(fd), _core(core), _localBufferAcks(localBufferAcks) {}

  void sendText(std::string text) override { queue(kText, {text.begin(), text.end()}); }
  void sendBinary(std::vector<uint8_t> frame) override { queue(kBinary, std::move(frame)); }
  void sendPing(const std::string& payload) override { queue(kPing, {payload.begin(), payload.end()}); }
  void close(uint16_t, const std::string&) override { queue(kClose, {}); }
  void queue(Opcode opcode, std::vector<uint8_t> payload) {
    std::lock_guard lock(_mutex);
    _queue.emplace_back(opcode, std::move(payload));
    _wake.notify_one();
  }

  /** Starts writing. `connection` is what the core named this socket. */
  void start(uint64_t connection) {
    _writer = std::thread([this, connection] { write(connection); });
  }

  void stop() {
    {
      std::lock_guard lock(_mutex);
      _stopped = true;
      _wake.notify_one();
    }
    if (_writer.joinable()) _writer.join();
  }

private:
  void write(uint64_t connection) {
    while (true) {
      std::pair<Opcode, std::vector<uint8_t>> next;
      {
        std::unique_lock lock(_mutex);
        _wake.wait(lock, [this] { return _stopped || !_queue.empty(); });
        if (_stopped) return;
        next = std::move(_queue.front());
        _queue.pop_front();
      }
      const auto& [opcode, payload] = next;
      if (opcode == kPing && _localBufferAcks) {
        _core.transportPong(connection, std::string(payload.begin(), payload.end()));
        continue;
      }
      // A client masks its frames; a mask of zeros leaves the payload as it is.
      std::vector<uint8_t> frame{static_cast<uint8_t>(0x80 | opcode)};
      const uint64_t length = payload.size();
      if (length < 126) {
        frame.push_back(static_cast<uint8_t>(0x80 | length));
      } else if (length <= 0xffff) {
        frame.insert(frame.end(), {0xfe, static_cast<uint8_t>(length >> 8), static_cast<uint8_t>(length)});
      } else {
        frame.push_back(0xff);
        for (int shift = 56; shift >= 0; shift -= 8) frame.push_back(static_cast<uint8_t>(length >> shift));
      }
      frame.insert(frame.end(), 4, 0);
      frame.insert(frame.end(), payload.begin(), payload.end());
      if (!writeAll(_fd, frame.data(), frame.size())) return;
    }
  }

  const int _fd;
  Core& _core;
  const bool _localBufferAcks;
  std::mutex _mutex;
  std::condition_variable _wake;
  std::deque<std::pair<Opcode, std::vector<uint8_t>>> _queue;
  bool _stopped = false;
  std::thread _writer;
};

int dial(uint16_t port) {
  const int fd = ::socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) die("no socket");
  sockaddr_in address{};
  address.sin_family = AF_INET;
  address.sin_port = htons(port);
  address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (::connect(fd, reinterpret_cast<sockaddr*>(&address), sizeof(address)) != 0) die("cannot connect");
  const int on = 1;
  ::setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &on, sizeof(on));
  const std::string upgrade =
      "GET /device HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
      "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n";
  if (!writeAll(fd, reinterpret_cast<const uint8_t*>(upgrade.data()), upgrade.size())) die("cannot upgrade");
  std::string head;
  while (head.find("\r\n\r\n") == std::string::npos) {
    uint8_t byte = 0;
    if (!readAll(fd, &byte, 1)) die("closed during the upgrade");
    head += static_cast<char>(byte);
  }
  if (head.find(" 101 ") == std::string::npos) die("the server refused the upgrade");
  return fd;
}

/** A thread of its own, standing for the JS thread and for handlers that answer later. */
class Worker {
public:
  Worker() : _thread([this] { run(); }) {}
  ~Worker() {
    post({});
    _thread.join();
  }

  bool post(std::function<void()> task) {
    std::lock_guard lock(_mutex);
    _tasks.push_back(std::move(task));
    _wake.notify_one();
    return true;
  }

private:
  void run() {
    while (true) {
      std::function<void()> task;
      {
        std::unique_lock lock(_mutex);
        _wake.wait(lock, [this] { return !_tasks.empty(); });
        task = std::move(_tasks.front());
        _tasks.pop_front();
      }
      if (!task) return;
      task();
    }
  }

  std::mutex _mutex;
  std::condition_variable _wake;
  std::deque<std::function<void()>> _tasks;
  std::thread _thread;
};

/** The byte at `offset` of the TypeScript tests' pattern (packages/link/src/link/testing.ts). */
uint8_t patternByte(size_t offset) { return static_cast<uint8_t>(offset % 251); }

struct Upload {
  std::shared_ptr<Channel> channel;
  Responder respond;
  size_t length = 0;
  bool intact = true;
};

void readUpload(const std::shared_ptr<Upload>& upload) {
  upload->channel->read([upload](ChannelRead read) {
    if (read.error) return upload->respond(Result::failure(ErrorCode::Internal, "the upload failed"));
    if (read.end) {
      upload->channel->end();
      return upload->respond(Result::success("{\"length\":" + std::to_string(upload->length) +
                                             ",\"intact\":" + (upload->intact ? "true" : "false") + "}"));
    }
    for (const uint8_t byte : read.bytes) upload->intact &= byte == patternByte(upload->length++);
    readUpload(upload);
  });
}

/** The pattern of the size `{"size":N}` asks for. */
std::vector<uint8_t> blobFor(const std::string& params) {
  std::vector<uint8_t> bytes(std::strtoull(params.c_str() + params.find(':') + 1, nullptr, 10));
  for (size_t i = 0; i < bytes.size(); i++) bytes[i] = patternByte(i);
  return bytes;
}

/** Answers with a blob, `after` having sent it. */
void download(Core& core, const Request& request, const Responder& respond, std::chrono::milliseconds after = {}) {
  const auto id = core.sendBlob(request, blobFor(request.params));
  if (!id) return respond(Result::failure(ErrorCode::Internal, "no channel"));
  std::this_thread::sleep_for(after); // the routing thread sends what it has meanwhile
  respond(Result::success(R"({"body":{"channel":0}})", {*id}));
}

void serveJs(JsSession& session, Worker& worker) {
  session.registerDomain("BridgeJs", JsHandler{[&worker](std::function<void()> task) { return worker.post(std::move(task)); },
                                               [&session](const std::string&, const std::string& params) {
                                                 const auto bytes = blobFor(params);
                                                 session.sendBlob(bytes.data(), bytes.size());
                                                 return std::string(R"({"body":{"channel":0}})");
                                               }});
}

void serve(Core& core, Worker& worker) {
  core.registerDomain("Bridge", 1, [&core, &worker](const Request& request, Responder respond) {
    if (request.method == "Bridge.echo") return respond(Result::success(request.params));
    if (request.method == "Bridge.download") return download(core, request, respond);
    if (request.method == "Bridge.later") {
      worker.post([&core, request, respond] { download(core, request, respond, std::chrono::milliseconds(50)); });
      return;
    }
    if (request.method == "Bridge.upload" && !request.channels.empty()) {
      auto upload = std::make_shared<Upload>();
      upload->channel = core.acceptChannel(request, request.channels[0]);
      upload->respond = std::move(respond);
      if (!upload->channel) return upload->respond(Result::failure(ErrorCode::Internal, "no channel"));
      return readUpload(upload);
    }
    respond(Result::failure(ErrorCode::MethodNotFound, request.method));
  });
}

} // namespace

int main(int argc, char** argv) {
  if (argc < 2) die("usage: bridge <port> [--local-buffer-acks]");
  const bool localBufferAcks = argc > 2 && std::string(argv[2]) == "--local-buffer-acks";
  // The hub closes while we may still be writing; that is a failed write, not a reason to die.
  std::signal(SIGPIPE, SIG_IGN);
  const int fd = dial(static_cast<uint16_t>(std::atoi(argv[1])));
  {
    Core core;
    Identity identity;
    identity.platform = "ios";
    identity.appId = "dev.example.bridge";
    identity.stableId = "host";
    core.setIdentity(identity);
    installDeviceLink(core);
    Worker worker;
    serve(core, worker);
    JsSession session(core, makeBlobSink(core));
    serveJs(session, worker);
    auto socket = std::make_shared<Socket>(fd, core, localBufferAcks);
    const uint64_t connection = core.transportOpened(socket, "ws://127.0.0.1/device");
    socket->start(connection);

    while (true) {
      uint8_t head[2];
      if (!readAll(fd, head, 2)) break;
      if ((head[0] & 0x80) == 0 || (head[1] & 0x80) != 0) die("a fragmented or masked frame");
      uint64_t length = head[1] & 0x7f;
      if (length >= 126) {
        uint8_t extended[8];
        const size_t bytes = length == 126 ? 2 : 8;
        if (!readAll(fd, extended, bytes)) break;
        length = 0;
        for (size_t i = 0; i < bytes; i++) length = (length << 8) | extended[i];
      }
      std::vector<uint8_t> payload(length);
      if (!readAll(fd, payload.data(), length)) break;
      const auto opcode = static_cast<Opcode>(head[0] & 0x0f);
      if (opcode == kClose) break;
      if (opcode == kText) core.transportText(connection, {payload.begin(), payload.end()});
      if (opcode == kBinary) core.transportBinary(connection, std::move(payload));
      if (opcode == kPing) socket->queue(kPong, std::move(payload));
      if (opcode == kPong) core.transportPong(connection, std::string(payload.begin(), payload.end()));
    }
    core.transportClosed(connection);
    core.routingThread().waitIdle();
    ::shutdown(fd, SHUT_RDWR);
    socket->stop();
  }
  ::close(fd);
  return 0;
}
