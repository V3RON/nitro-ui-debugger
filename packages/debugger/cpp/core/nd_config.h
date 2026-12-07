// The Debug-only compile switch (SPEC §9). Every translation unit of the core is
// wrapped in `#if NITRO_DEBUGGER_ENABLED`, so Release builds contain none of it.
#ifndef NITRO_DEBUGGER_ND_CONFIG_H
#define NITRO_DEBUGGER_ND_CONFIG_H

#ifndef NITRO_DEBUGGER_ENABLED
/* `-DDEBUG=0` is off. The arithmetic also accepts a DEBUG defined as nothing. */
#if defined(DEBUG) && (2 * DEBUG + 1) != 1
#define NITRO_DEBUGGER_ENABLED 1
#else
#define NITRO_DEBUGGER_ENABLED 0
#endif
#endif

#endif
