func openCorruptFile() {
    decodeHeader([])
}

func decodeHeader(_ bytes: [UInt8]) {
    guard let first = bytes.first else {
        fatalError("smoke: deliberate crash")
    }
    print(first)
}
