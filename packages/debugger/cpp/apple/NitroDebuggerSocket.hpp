// The iOS socket (SPEC §5.1, §6.2): one NSURLSessionWebSocketTask at a time, feeding the core, with
// 2 s reconnects and the saved hub URL.
#pragma once

#import <Foundation/Foundation.h>

#include "../core/Core.hpp"

NS_ASSUME_NONNULL_BEGIN

/** Every method is safe to call from any thread and never blocks. */
@interface NitroDebuggerSocket : NSObject

/** `core` must live as long as the process. */
- (instancetype)initWithCore:(nitrodebugger::Core*)core NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;

/** The core's connector: saves `url` and keeps a socket to it, replacing one to another URL. */
- (void)connectToURL:(NSString*)url;

/** Connects to the URL saved by an earlier run, if there is one (SPEC §6.1). */
- (void)connectToSavedURL;

@end

NS_ASSUME_NONNULL_END
