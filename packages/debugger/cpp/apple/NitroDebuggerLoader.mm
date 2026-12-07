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

NSString* machine() {
  utsname system{};
  return uname(&system) == 0 ? @(system.machine) : nil;
}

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

nitrodebugger::Identity identity() {
  UIDevice* device = UIDevice.currentDevice;
  NSString* udid = environment(@"SIMULATOR_UDID");
  nitrodebugger::Identity identity;
  identity.platform = "ios";
  identity.appId = utf8(NSBundle.mainBundle.bundleIdentifier);
  identity.stableId = utf8(stableId());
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
  nitrodebugger::installDeviceLink(core);
  NitroDebuggerSocket* socket = [[NitroDebuggerSocket alloc] initWithCore:&core];
  [socket connectToSavedURL];
  core.setConnector([socket](const std::string& url) {
    @autoreleasepool {
      NSString* string = @(url.c_str());
      if (string != nil) [socket connectToURL:string];
    }
  });
}

}

@interface NitroDebuggerLoader : NSObject
@end

@implementation NitroDebuggerLoader

+ (void)load {
  nitrodebugger::Core& core = nitrodebugger::Core::shared();
  core.setLogger([](const std::string& message) {
    static const os_log_t log = os_log_create("nitro-ui-debugger", "debugger");
    os_log(log, "%{public}s", message.c_str());
  });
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
