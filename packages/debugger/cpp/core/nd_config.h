#ifndef NITRO_DEBUGGER_ND_CONFIG_H
#define NITRO_DEBUGGER_ND_CONFIG_H

#ifndef NITRO_DEBUGGER_ENABLED
#if defined(DEBUG) && (2 * DEBUG + 1) != 1
#define NITRO_DEBUGGER_ENABLED 1
#else
#define NITRO_DEBUGGER_ENABLED 0
#endif
#endif

#endif
