#include "ThrowHook.h"

#include <CoreFoundation/CoreFoundation.h>
#include <dlfcn.h>
#include <execinfo.h>
#include <objc/runtime.h>
#include <os/lock.h>
#include <stdatomic.h>
#include <string.h>
#include <sys/syslimits.h>

/// A button tap is tens of frames deep before the app's first line, and a rethrow can only be
/// checked on a whole stack.
#define MOST_FRAMES 128
/// `backtrace_async` begins with `recordThrow` itself and then `swift_willThrow`.
#define FRAMES_ABOVE_THROW_SITE 2

typedef void (*WillThrowHandler)(void *error);

typedef struct {
    size_t count;
    bool thrownElsewhere;
    void *frames[MOST_FRAMES];
} ThrowRecord;

static _Atomic(WillThrowHandler) handlerBefore;
static atomic_bool recording;
static os_unfair_lock recordLock = OS_UNFAIR_LOCK_INIT;
static const char recordKey;
static char appFolder[PATH_MAX];
static size_t appFolderLength;

static bool isAppCode(const void *address) {
    Dl_info image;
    return dladdr(address, &image) && strncmp(image.dli_fname, appFolder, appFolderLength) == 0;
}

/// Whether a second throw of one error object is that error on its way up. It is when a system
/// library throws it on, or when a function that was on the first stack rethrows it: then every
/// frame outside that function returns to the same address as before. A reused error object
/// thrown from another call site does not pass.
static bool isPassingUp(const ThrowRecord *first, const ThrowRecord *later) {
    size_t at = FRAMES_ABOVE_THROW_SITE;
    if (at >= later->count) return false;
    if (!isAppCode(later->frames[at])) return true;
    size_t outside = later->count - at - 1;
    if (outside == 0 || first->count == MOST_FRAMES || later->count == MOST_FRAMES) return false;
    if (outside >= first->count) return false;
    return memcmp(first->frames + first->count - outside, later->frames + at + 1,
                  outside * sizeof(void *)) == 0;
}

/// Runs inside every `throw`, so it calls nothing that runs app code, and takes its one lock
/// around runtime calls on its own data only. The record hangs on the error object and is
/// freed with it, so an address used again starts with none.
static void recordThrow(void *error) {
    WillThrowHandler before = atomic_load(&handlerBefore);
    if (before) before(error);
    if (!error || !atomic_load_explicit(&recording, memory_order_relaxed)) return;

    ThrowRecord thrown = {0};
    thrown.count = backtrace_async(thrown.frames, MOST_FRAMES, NULL);

    os_unfair_lock_lock(&recordLock);
    CFMutableDataRef kept = (CFMutableDataRef)objc_getAssociatedObject((id)error, &recordKey);
    if (kept) {
        ThrowRecord *first = (ThrowRecord *)CFDataGetMutableBytePtr(kept);
        bool sameStack = first->count == thrown.count &&
            memcmp(first->frames, thrown.frames, thrown.count * sizeof(void *)) == 0;
        if (!sameStack && !isPassingUp(first, &thrown)) first->thrownElsewhere = true;
    } else {
        size_t used = offsetof(ThrowRecord, frames) + thrown.count * sizeof(void *);
        CFMutableDataRef data = CFDataCreateMutable(NULL, (CFIndex)used);
        if (data) {
            CFDataAppendBytes(data, (const UInt8 *)&thrown, (CFIndex)used);
            objc_setAssociatedObject((id)error, &recordKey, (id)data, OBJC_ASSOCIATION_RETAIN);
            CFRelease(data);
        }
    }
    os_unfair_lock_unlock(&recordLock);
}

bool fslInstallThrowHook(void) {
    static bool installed;
    if (installed) return true;
    _Atomic(WillThrowHandler) *slot = (_Atomic(WillThrowHandler) *)dlsym(RTLD_DEFAULT, "_swift_willThrow");
    Dl_info own;
    if (!slot || !dladdr((const void *)recordThrow, &own)) return false;
    const char *fileName = strrchr(own.dli_fname, '/');
    appFolderLength = fileName ? (size_t)(fileName - own.dli_fname) + 1 : 0;
    if (appFolderLength == 0 || appFolderLength >= sizeof appFolder) return false;
    memcpy(appFolder, own.dli_fname, appFolderLength);
    WillThrowHandler current = atomic_load(slot);
    do {
        atomic_store(&handlerBefore, current);
    } while (!atomic_compare_exchange_weak(slot, &current, recordThrow));
    installed = true;
    return true;
}

void fslSetThrowHookEnabled(bool enabled) {
    atomic_store(&recording, enabled);
}

size_t fslThrownStack(const void *error, void **frames, size_t capacity) {
    size_t count = 0;
    if (!atomic_load(&recording)) return 0;
    os_unfair_lock_lock(&recordLock);
    CFDataRef kept = (CFDataRef)objc_getAssociatedObject((id)error, &recordKey);
    const ThrowRecord *record = kept ? (const ThrowRecord *)CFDataGetBytePtr(kept) : NULL;
    if (record && !record->thrownElsewhere && record->count > FRAMES_ABOVE_THROW_SITE) {
        count = record->count - FRAMES_ABOVE_THROW_SITE;
        if (count > capacity) count = capacity;
        memcpy(frames, record->frames + FRAMES_ABOVE_THROW_SITE, count * sizeof(void *));
    }
    os_unfair_lock_unlock(&recordLock);
    return count;
}
