import Foundation

func rebuildIndex() {
    spinTheMainThread(for: 10)
}

func spinTheMainThread(for seconds: TimeInterval) {
    let end = Date.now.addingTimeInterval(seconds)
    var total: UInt64 = 0
    while Date.now < end {
        for step in 0..<10_000 { total &+= UInt64(step) }
    }
    print(total)
}
