#pragma once

#import <Foundation/Foundation.h>

#include "../core/Core.hpp"

NS_ASSUME_NONNULL_BEGIN

@interface NitroDebuggerSocket : NSObject

- (instancetype)initWithCore:(nitrodebugger::Core*)core NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;

- (void)connectToURL:(NSString*)url;

- (void)connectToSavedURL;

@end

NS_ASSUME_NONNULL_END
