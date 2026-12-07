// The third-party module's own startup hook on iOS: an Objective-C +load, like Nitrogen's autolinking.
#import <Foundation/Foundation.h>

extern "C" void spike_third_bind(const char* from);

@interface SpikeThirdLoader : NSObject
@end

@implementation SpikeThirdLoader
+ (void)load {
  spike_third_bind("+load");
}
@end
