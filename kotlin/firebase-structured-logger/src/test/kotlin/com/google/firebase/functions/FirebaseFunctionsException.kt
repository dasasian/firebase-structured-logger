package com.google.firebase.functions

/** Stands for the callable's error, which the client knows by its name, with no Firebase. */
class FirebaseFunctionsException(val code: Code) : Exception("a callable failed") {
    enum class Code { INVALID_ARGUMENT, INTERNAL, UNAUTHENTICATED }
}
