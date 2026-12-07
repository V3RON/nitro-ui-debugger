// vendor/yyjson is https://github.com/ibireme/yyjson, tag 0.13.0 (commit
// 6447536015f3d600f3d65323b10976103b337ca7), MIT. `yyjson.h` and `LICENSE` are
// unchanged; `src/yyjson.c` is unchanged but named `yyjson_impl.h`.
#pragma once

#define YYJSON_DISABLE_FILE 1
#define YYJSON_DISABLE_UTILS 1
#define YYJSON_DISABLE_INCR_READER 1
#define YYJSON_DISABLE_NON_STANDARD 1

#include "nd_yyjson_prefix.h"

#include "vendor/yyjson/yyjson.h"
