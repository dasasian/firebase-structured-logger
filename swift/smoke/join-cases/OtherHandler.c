#include <dlfcn.h>
#include <stdatomic.h>

static atomic_int calls;

static void countThrow(void *error) {
    (void)error;
    atomic_fetch_add(&calls, 1);
}

void installOtherHandler(void) {
    _Atomic(void (*)(void *)) *slot = dlsym(RTLD_DEFAULT, "_swift_willThrow");
    atomic_store(slot, countThrow);
}

int otherHandlerCalls(void) {
    return atomic_load(&calls);
}
