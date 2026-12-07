// iOS side of the spike: starts from +load, waits for didFinishLaunching, owns the WebSocket.
// Nothing references this file's symbols, on purpose: the spike checks that +load still runs.
#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>

#include <SpikeDebug/DebugCore.hpp>
#include <string>

static NSString* const kHubURLKey = @"SpikeDebugHubURL";

@interface SpikeDebugSocket : NSObject <NSURLSessionWebSocketDelegate>
@property(nonatomic, strong) NSURLSession* session;
@property(nonatomic, strong) NSURLSessionWebSocketTask* task;
@property(nonatomic, strong) NSOperationQueue* queue;
@property(nonatomic, copy) NSString* url;
@property(nonatomic, assign) BOOL open;
+ (instancetype)shared;
- (void)connectTo:(NSString*)url reason:(NSString*)reason;
@end

@implementation SpikeDebugSocket

+ (instancetype)shared {
  static SpikeDebugSocket* instance;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    instance = [SpikeDebugSocket new];
    instance.queue = [NSOperationQueue new];
    instance.queue.maxConcurrentOperationCount = 1;
    instance.queue.name = @"spike.debug.socket";
  });
  return instance;
}

- (void)connectTo:(NSString*)url reason:(NSString*)reason {
  [self.queue addOperationWithBlock:^{
    if ([url isEqualToString:self.url] && (self.open || self.task != nil)) {
      spikedebug::mark(std::string("connect ignored, already on ") + url.UTF8String);
      return;
    }
    [[NSUserDefaults standardUserDefaults] setObject:url forKey:kHubURLKey];
    self.url = url;
    [self.task cancelWithCloseCode:NSURLSessionWebSocketCloseCodeGoingAway reason:nil];
    spikedebug::mark(std::string("connecting (") + reason.UTF8String + ") to " + url.UTF8String);
    if (self.session == nil) {
      self.session = [NSURLSession sessionWithConfiguration:NSURLSessionConfiguration.defaultSessionConfiguration
                                                   delegate:self
                                              delegateQueue:self.queue];
    }
    self.task = [self.session webSocketTaskWithURL:[NSURL URLWithString:url]];
    self.task.maximumMessageSize = 64 * 1024 * 1024;
    [self.task resume];
  }];
}

- (void)URLSession:(NSURLSession*)session webSocketTask:(NSURLSessionWebSocketTask*)task didOpenWithProtocol:(NSString*)protocol {
  if (task != self.task) return;
  self.open = YES;
  __weak SpikeDebugSocket* weakSelf = self;
  spikedebug::setTransport(
      [weakSelf](const std::string& text) {
        NSString* string = [[NSString alloc] initWithBytes:text.data() length:text.size() encoding:NSUTF8StringEncoding];
        [weakSelf.task sendMessage:[[NSURLSessionWebSocketMessage alloc] initWithString:string] completionHandler:^(NSError* error) {
          if (error) spikedebug::log(std::string("send text failed: ") + error.localizedDescription.UTF8String);
        }];
      },
      [weakSelf](const uint8_t* bytes, size_t size) {
        NSData* data = [NSData dataWithBytes:bytes length:size];
        [weakSelf.task sendMessage:[[NSURLSessionWebSocketMessage alloc] initWithData:data] completionHandler:^(NSError* error) {
          if (error) spikedebug::log(std::string("send binary failed: ") + error.localizedDescription.UTF8String);
        }];
      });
  spikedebug::onSocketOpen(NSUUID.UUID.UUIDString.UTF8String);
  [self receive:task];
}

- (void)receive:(NSURLSessionWebSocketTask*)task {
  __weak SpikeDebugSocket* weakSelf = self;
  [task receiveMessageWithCompletionHandler:^(NSURLSessionWebSocketMessage* message, NSError* error) {
    if (error != nil || message == nil) return; // didClose / didCompleteWithError handle reconnects
    if (message.type == NSURLSessionWebSocketMessageTypeString) {
      spikedebug::onText(std::string(message.string.UTF8String));
    } else {
      spikedebug::onBinary(static_cast<const uint8_t*>(message.data.bytes), message.data.length);
    }
    [weakSelf receive:task];
  }];
}

- (void)closed:(NSURLSessionTask*)task why:(NSString*)why {
  if (task != self.task) return;
  self.open = NO;
  self.task = nil;
  spikedebug::clearTransport();
  spikedebug::mark(std::string("socket closed: ") + why.UTF8String);
  NSString* url = self.url;
  self.url = nil;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
    [self connectTo:url reason:@"retry"];
  });
}

- (void)URLSession:(NSURLSession*)session webSocketTask:(NSURLSessionWebSocketTask*)task
    didCloseWithCode:(NSURLSessionWebSocketCloseCode)closeCode reason:(NSData*)reason {
  [self closed:task why:[NSString stringWithFormat:@"close code %ld", (long)closeCode]];
}

- (void)URLSession:(NSURLSession*)session task:(NSURLSessionTask*)task didCompleteWithError:(NSError*)error {
  [self closed:task why:error ? error.localizedDescription : @"completed"];
}

@end

static std::string json(NSString* value) {
  if (value == nil) return "null";
  return "\"" + spikedebug::escape(value.UTF8String) + "\"";
}

@interface SpikeDebugLoader : NSObject
@end

@implementation SpikeDebugLoader

+ (void)load {
  spikedebug::mark("+load (iOS)");
  spikedebug::setConnector([](const std::string& url) {
    [[SpikeDebugSocket shared] connectTo:[NSString stringWithUTF8String:url.c_str()] reason:@"js"];
  });
  [[NSNotificationCenter defaultCenter] addObserverForName:UIApplicationDidFinishLaunchingNotification
                                                    object:nil
                                                     queue:nil
                                                usingBlock:^(NSNotification* note) {
                                                  [SpikeDebugLoader didFinishLaunching];
                                                }];
}

+ (void)didFinishLaunching {
  spikedebug::mark("didFinishLaunching (iOS)");
  NSDictionary* environment = NSProcessInfo.processInfo.environment;
  UIDevice* device = UIDevice.currentDevice;
  std::string identity = "{\"platform\":\"ios\"";
  identity += ",\"SIMULATOR_UDID\":" + json(environment[@"SIMULATOR_UDID"]);
  identity += ",\"SIMULATOR_DEVICE_NAME\":" + json(environment[@"SIMULATOR_DEVICE_NAME"]);
  identity += ",\"SIMULATOR_MODEL_IDENTIFIER\":" + json(environment[@"SIMULATOR_MODEL_IDENTIFIER"]);
  identity += ",\"SIMULATOR_RUNTIME_VERSION\":" + json(environment[@"SIMULATOR_RUNTIME_VERSION"]);
  identity += ",\"identifierForVendor\":" + json(device.identifierForVendor.UUIDString);
  identity += ",\"deviceName\":" + json(device.name);
  identity += ",\"model\":" + json(device.model);
  identity += ",\"systemVersion\":" + json(device.systemVersion);
  identity += ",\"bundleId\":" + json(NSBundle.mainBundle.bundleIdentifier);
  identity += ",\"pid\":" + std::to_string(NSProcessInfo.processInfo.processIdentifier);
  identity += "}";
  spikedebug::setIdentity(identity);
  spikedebug::log("identity " + identity);

  NSString* saved = [[NSUserDefaults standardUserDefaults] stringForKey:kHubURLKey];
  if (saved != nil) {
    spikedebug::mark("connecting from saved URL before JS");
    [[SpikeDebugSocket shared] connectTo:saved reason:@"saved"];
  }
}

@end
