@file:OptIn(InternalFslApi::class, ExperimentalSerializationApi::class)

package com.dasasian.fsl.navigation3

import com.dasasian.fsl.InternalFslApi
import com.dasasian.fsl.NavigationLabels
import com.dasasian.fsl.RouterAccess
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.StructureKind
import kotlinx.serialization.encoding.AbstractEncoder
import kotlinx.serialization.encoding.CompositeEncoder
import kotlinx.serialization.modules.EmptySerializersModule
import kotlinx.serialization.modules.SerializersModule
import kotlinx.serialization.serializerOrNull

/** What a serializable key says of its screen, by the rule that Navigation 2 has for its routes. */
internal object KeyNaming {
    fun labelsOf(key: Any): NavigationLabels {
        val serializer = serializerOfAnAppsClassOrObject(key.javaClass) ?: return NavigationLabels()
        val descriptor = serializer.descriptor
        val required = (0 until descriptor.elementsCount)
            .filterNot { descriptor.isElementOptional(it) || descriptor.getElementDescriptor(it).isAList }
            .map(descriptor::getElementName)
        val values = if (required.isEmpty()) emptyMap() else valuesOf(serializer, key)
        return RouterAccess.labelsOfRoute(
            RouterAccess.nameOfSerial(descriptor.serialName),
            RouterAccess.patternOfSerial(descriptor.serialName) + required.joinToString("") { "/{$it}" },
            values::get,
        )
    }

    private val SerialDescriptor.isAList: Boolean get() = kind == StructureKind.LIST || kind == StructureKind.MAP

    private fun serializerOfAnAppsClassOrObject(type: Class<*>): KSerializer<Any>? {
        val serializer = attempt { serializerOrNull(type) } ?: attempt { serializerOfAPrivateObject(type) } ?: return null
        val descriptor = serializer.descriptor
        val isOfTheApp = !descriptor.serialName.startsWith("kotlin.")
        val isAClassOrAnObject = descriptor.kind == StructureKind.CLASS || descriptor.kind == StructureKind.OBJECT
        return serializer.takeIf { isOfTheApp && isAClassOrAnObject }
    }

    private fun attempt(lookUp: () -> KSerializer<Any>?): KSerializer<Any>? = try {
        lookUp()
    } catch (notFoundByReflection: Exception) {
        null
    }

    @Suppress("UNCHECKED_CAST")
    private fun serializerOfAPrivateObject(type: Class<*>): KSerializer<Any>? {
        val instance = type.declaredFields.firstOrNull { it.name == "INSTANCE" && it.type == type } ?: return null
        val serializer = type.declaredMethods.firstOrNull { it.name == "serializer" && it.parameterCount == 0 } ?: return null
        instance.isAccessible = true
        serializer.isAccessible = true
        return serializer.invoke(instance.get(null)) as? KSerializer<Any>
    }

    private fun valuesOf(serializer: KSerializer<Any>, key: Any): Map<String, String> {
        val values = SingleValuesByName()
        try {
            serializer.serialize(values, key)
        } catch (aValueThatNeedsMoreThanItsSerializer: Exception) {
            return values.ofTheKey
        }
        return values.ofTheKey
    }
}

private class SingleValuesByName : AbstractEncoder() {
    override val serializersModule: SerializersModule = EmptySerializersModule()
    val ofTheKey = HashMap<String, String>()
    private var depth = 0
    private var name: String? = null

    override fun beginStructure(descriptor: SerialDescriptor): CompositeEncoder {
        depth += 1
        return this
    }

    override fun endStructure(descriptor: SerialDescriptor) {
        depth -= 1
    }

    override fun encodeElement(descriptor: SerialDescriptor, index: Int): Boolean {
        if (depth == 1) name = descriptor.getElementName(index)
        return true
    }

    override fun encodeValue(value: Any) = keep(value.toString())

    override fun encodeNull() = keep("null")

    override fun encodeEnum(enumDescriptor: SerialDescriptor, index: Int) = keep(enumDescriptor.getElementName(index))

    private fun keep(value: String) {
        if (depth == 1) name?.let { ofTheKey[it] = value }
    }
}
