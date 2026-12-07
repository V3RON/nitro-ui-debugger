// A "device" on this Mac: the real core and link, with the socket on stdin and stdout, one frame per
// line: `T <json>` or `B <base64>`.
#pragma once

#ifdef __cplusplus
extern "C" {
#endif

/** Connects, then serves until stdin closes. Register domains first. Does not return. */
void host_device_run(void);

#ifdef __cplusplus
}
#endif
