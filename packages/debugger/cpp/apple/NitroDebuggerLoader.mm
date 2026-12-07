// How the debugger starts on iOS (SPEC §6.1): `+load` at image load, then identity and networking in
// `didFinishLaunching`. Nothing references this file; the `+load` class keeps it linked [S-1].
#include "../core/nd_config.h"
#include <TargetConditionals.h>

#if NITRO_DEBUGGER_ENABLED && TARGET_OS_IOS

#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>
#import <os/log.h>
#include <sys/utsname.h>

#import "NitroDebuggerSocket.hpp"

#include "../core/Core.hpp"
#include "../link/DeviceLink.hpp"

#include <string>

namespace {

std::string utf8(NSString* value) {
  return value.UTF8String ?: "";
}

NSString* environment(NSString* name) {
  NSString* value = NSProcessInfo.processInfo.environment[name];
  return value.length > 0 ? value : nil;
}

/** The hardware name, such as `iPhone17,1`. */
NSString* machine() {
  utsname system{};
  return uname(&system) == 0 ? @(system.machine) : nil;
}

// SPEC-GAP: §4.2 does not say what to report while `identifierForVendor` is nil (a device restarted and
// not yet unlocked). The hub refuses an empty `stableId`, so an id of our own stands in, kept so the
// device key stays the same.
NSString* stableId() {
  NSString* vendor = UIDevice.currentDevice.identifierForVendor.UUIDString;
  if (vendor != nil) return vendor;
  NSString* const key = @"NitroDebuggerStableId";
  NSString* saved = [NSUserDefaults.standardUserDefaults stringForKey:key];
  if (saved != nil) return saved;
  NSString* created = NSUUID.UUID.UUIDString;
  [NSUserDefaults.standardUserDefaults setObject:created forKey:key];
  return created;
}

/** SPEC §4.2, §5.3. The core adds `processId`. */
nitrodebugger::Identity identity() {
  UIDevice* device = UIDevice.currentDevice;
  NSString* udid = environment(@"SIMULATOR_UDID");
  nitrodebugger::Identity identity;
  identity.platform = "ios";
  identity.appId = utf8(NSBundle.mainBundle.bundleIdentifier);
  identity.stableId = utf8(stableId());
  // In a simulator `UIDevice` does not name the simulator; its environment does [S-8].
  identity.name = utf8(environment(@"SIMULATOR_DEVICE_NAME") ?: device.name);
  identity.model = utf8(environment(@"SIMULATOR_MODEL_IDENTIFIER") ?: machine() ?: device.model);
  identity.osVersion = utf8(device.systemVersion);
  if (udid != nil) identity.simulatorUdid = utf8(udid);
  identity.pid = NSProcessInfo.processInfo.processIdentifier;
  return identity;
}

void start() {
  nitrodebugger::Core& core = nitrodebugger::Core::shared();
  core.setIdentity(identity());
  // Before the first socket opens (cpp/link/DeviceLink.hpp).
  nitrodebugger::installDeviceLink(core);
  NitroDebuggerSocket* socket = [[NitroDebuggerSocket alloc] initWithCore:&core];
  // Before JS on a cold start (SPEC §6.1). First, so that a URL JS already asked for wins.
  [socket connectToSavedURL];
  core.setConnector([socket](const std::string& url) {
    @autoreleasepool {
      NSString* string = @(url.c_str());
      if (string != nil) [socket connectToURL:string];
    }
  });
}

} // namespace

@interface NitroDebuggerLoader : NSObject
@end

@implementation NitroDebuggerLoader

+ (void)load {
  // The core is a function-local static, so other modules' `+load` may reach it first, in any order.
  nitrodebugger::Core& core = nitrodebugger::Core::shared();
  core.setLogger([](const std::string& message) {
    static const os_log_t log = os_log_create("nitro-ui-debugger", "debugger");
    os_log(log, "%{public}s", message.c_str());
  });
  // The routing thread is a plain C++ thread.
  core.routingThread().setTaskWrapper([](const nitrodebugger::RoutingThread::Task& task) {
    @autoreleasepool {
      task();
    }
  });
  [NSNotificationCenter.defaultCenter addObserverForName:UIApplicationDidFinishLaunchingNotification
                                                  object:nil
                                                   queue:nil
                                              usingBlock:^(NSNotification*) {
                                                static dispatch_once_t once;
                                                dispatch_once(&once, ^{
                                                  start();
                                                });
                                              }];
}

@end

#endif
