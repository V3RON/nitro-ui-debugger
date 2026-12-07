#import <Foundation/Foundation.h>

extern "C" void spike_hard_bind(const char* from);

@interface SpikeHardLoader : NSObject
@end

@implementation SpikeHardLoader
+ (void)load {
  spike_hard_bind("+load");
}
@end
