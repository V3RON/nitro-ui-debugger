/* The header alone, as a C99 module sees it, and the v1 layout (frozen). */
#include <NitroDebugger/nitro_debug.h>

#define ASSERT_LAYOUT(name, condition) typedef char name[(condition) ? 1 : -1]
#define SLOT(n) (2 * sizeof(uint32_t) + (n) * sizeof(void (*)(void)))

ASSERT_LAYOUT(version_first, offsetof(nd_api_v1, version) == 0);
ASSERT_LAYOUT(size_second, offsetof(nd_api_v1, size) == sizeof(uint32_t));
ASSERT_LAYOUT(register_domain_slot, offsetof(nd_api_v1, register_domain) == SLOT(0));
ASSERT_LAYOUT(emit_slot, offsetof(nd_api_v1, emit) == SLOT(1));
ASSERT_LAYOUT(subscribe_slot, offsetof(nd_api_v1, subscribe) == SLOT(2));
ASSERT_LAYOUT(call_slot, offsetof(nd_api_v1, call) == SLOT(3));
ASSERT_LAYOUT(unregister_domain_slot, offsetof(nd_api_v1, unregister_domain) == SLOT(4));
ASSERT_LAYOUT(unsubscribe_slot, offsetof(nd_api_v1, unsubscribe) == SLOT(5));
ASSERT_LAYOUT(is_enabled_slot, offsetof(nd_api_v1, is_enabled) == SLOT(6));
ASSERT_LAYOUT(set_enabled_listener_slot, offsetof(nd_api_v1, set_enabled_listener) == SLOT(7));
ASSERT_LAYOUT(nothing_else, sizeof(nd_api_v1) == SLOT(8));
