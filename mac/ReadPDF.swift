import Foundation
import PDFKit

// Runs in a separate process and receives only the bytes the user selected.
let data = FileHandle.standardInput.readDataToEndOfFile()
guard let doc = PDFDocument(data: data), !doc.isLocked, doc.allowsCopying, doc.pageCount <= 500 else { exit(1) }
var chars = 0
for number in 0..<doc.pageCount {
    let text = doc.page(at: number)?.string ?? ""
    chars += text.utf16.count
    if chars > 100_000 { exit(2) }
    print(text)
}
