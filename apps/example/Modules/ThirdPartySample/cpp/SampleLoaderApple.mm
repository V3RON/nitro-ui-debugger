// The module's own startup hook on iOS. +load order across modules is unspecified, and the debugger
// accepts registrations in any order, before its socket exists.
#import <Foundation/Foundation.h>

#include "SampleBinding.hpp"

@interface ThirdPartySampleLoader : NSObject
@end

@implementation ThirdPartySampleLoader
+ (void)load {
  third_party_sample_bind();
}
@end
