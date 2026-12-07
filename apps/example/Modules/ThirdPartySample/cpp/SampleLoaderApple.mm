#import <Foundation/Foundation.h>

#include "SampleBinding.hpp"

@interface ThirdPartySampleLoader : NSObject
@end

@implementation ThirdPartySampleLoader
+ (void)load {
  third_party_sample_bind();
}
@end
