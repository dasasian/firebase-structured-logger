#include <stdbool.h>
#include <stddef.h>

/// Starts recording where each Swift error is thrown. A handler that was installed before is
/// still called. False when this Swift runtime has no handler slot; nothing changes then.
/// Call from the main thread.
bool fslInstallThrowHook(void);

/// Off, no stack is recorded or returned. The handler stays installed.
void fslSetThrowHookEnabled(bool enabled);

/// Copies the stack of the first throw of this very error object, from the throwing function
/// outwards, and returns how many frames. 0 when none is known, or when the same object was also
/// thrown somewhere that does not look like it passing up: better none than another error's.
/// `error` is the box of an `any Error`. Addresses are as `backtrace_async` gives them.
size_t fslThrownStack(const void *error, void **frames, size_t capacity);
