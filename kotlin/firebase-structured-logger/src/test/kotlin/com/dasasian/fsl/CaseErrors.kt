package com.dasasian.fsl

class PaymentError(message: String) : Exception(message)
class TimeoutError(message: String) : Exception(message)
class ParseError(message: String) : Exception(message)
class SyncError(message: String) : Exception(message)
class SaveError(message: String) : Exception(message)
class ExportError(message: String) : Exception(message)
class StockError(message: String) : Exception(message)
class CartError(message: String) : Exception(message)

val caseErrors: Map<String, (String) -> Exception> = mapOf(
    "PaymentError" to ::PaymentError,
    "TimeoutError" to ::TimeoutError,
    "ParseError" to ::ParseError,
    "SyncError" to ::SyncError,
    "SaveError" to ::SaveError,
    "ExportError" to ::ExportError,
    "StockError" to ::StockError,
    "CartError" to ::CartError,
)
