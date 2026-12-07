// The Debug-only compile switch (SPEC §9). Every translation unit of the core is
// wrapped in `#if NITRO_DEBUGGER_ENABLED`, so Release builds contain none of it.
#ifndef NITRO_DEBUGGER_ND_CONFIG_H
#define NITRO_DEBUGGER_ND_CONFIG_H

#ifndef NITRO_DEBUGGER_ENABLED
#if defined(DEBUG)
#define NITRO_DEBUGGER_ENABLED 1
#else
#define NITRO_DEBUGGER_ENABLED 0
#endif
#endif

#endif
