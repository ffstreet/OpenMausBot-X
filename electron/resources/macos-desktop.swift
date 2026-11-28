import AppKit
import ApplicationServices
import Darwin
import Foundation
import ImageIO
import UniformTypeIdentifiers

typealias JSON = [String: Any]

struct DesktopError: Error {
    let message: String
    init(_ message: String) { self.message = message }
}

let integer: JSON = ["type": "integer"]
let string: JSON = ["type": "string"]

func tool(_ name: String, _ description: String, _ properties: JSON = [:], required: [String] = []) -> JSON {
    [
        "name": name, "description": description,
        "inputSchema": ["type": "object", "properties": properties, "required": required, "additionalProperties": false]
    ]
}

let tools = [
    tool("get_desktop_state", "Take a screenshot of the Mac's main display. Use the returned screenshot coordinates for input."),
    tool("get_screen_size", "Read the coordinate bounds of the Mac's main display."),
    tool("click", "Click a point on the main display. This uses the foreground mouse.", [
        "x": integer, "y": integer, "button": ["type": "string", "enum": ["left", "right"]], "count": ["type": "integer", "enum": [1, 2]]
    ], required: ["x", "y"]),
    tool("scroll", "Scroll at a point on the main display.", [
        "x": integer, "y": integer, "direction": ["type": "string", "enum": ["up", "down", "left", "right"]], "amount": integer
    ], required: ["x", "y", "direction", "amount"]),
    tool("press_key", "Press a key on the focused app. Common names include Return, Escape, Tab, Space, Backspace and the arrow keys. Optional modifiers are Command, Option, Control or Shift.", [
        "key": string, "modifiers": ["type": "array", "items": string, "maxItems": 4]
    ], required: ["key"]),
    tool("type_text", "Type text into the focused app using the foreground keyboard.", ["text": string], required: ["text"]),
]

func requireScreen() throws {
    guard CGPreflightScreenCaptureAccess() else { throw DesktopError("Screen Recording permission is required.") }
}

func requireInput() throws {
    try requireScreen()
    guard AXIsProcessTrusted() else { throw DesktopError("Accessibility permission is required.") }
}

func displayBounds() -> CGRect { CGDisplayBounds(CGMainDisplayID()) }

func sizeResult() -> JSON {
    let bounds = displayBounds()
    return ["width": Int(bounds.width), "height": Int(bounds.height), "scale_factor": 1]
}

func textBlock(_ text: String) -> JSON { ["type": "text", "text": text] }

func screenshot() throws -> [JSON] {
    try requireScreen()
    let display = CGMainDisplayID()
    let bounds = displayBounds()
    guard let image = CGDisplayCreateImage(display),
          let context = CGContext(
            data: nil, width: Int(bounds.width), height: Int(bounds.height), bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
          ) else { throw DesktopError("The main display could not be captured.") }
    context.draw(image, in: CGRect(origin: .zero, size: bounds.size))
    let data = NSMutableData()
    guard let scaled = context.makeImage(),
          let output = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
    else { throw DesktopError("The screenshot could not be encoded.") }
    CGImageDestinationAddImage(output, scaled, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
    guard CGImageDestinationFinalize(output) else { throw DesktopError("The screenshot could not be encoded.") }
    return [
        textBlock("Main display, \(scaled.width) × \(scaled.height). Coordinates start at the top left."),
        ["type": "image", "data": data.base64EncodedString(), "mimeType": "image/jpeg"],
    ]
}

func point(_ args: JSON) throws -> CGPoint {
    let bounds = displayBounds()
    guard let x = args["x"] as? Int, let y = args["y"] as? Int,
          x >= 0, y >= 0, CGFloat(x) < bounds.width, CGFloat(y) < bounds.height
    else { throw DesktopError("The point is outside the main display.") }
    return CGPoint(x: bounds.minX + CGFloat(x), y: bounds.minY + CGFloat(y))
}

func click(_ args: JSON) throws {
    let location = try point(args)
    let button = args["button"] as? String ?? "left"
    let count = args["count"] as? Int ?? 1
    guard ["left", "right"].contains(button), (1...2).contains(count) else { throw DesktopError("Invalid click.") }
    let right = button == "right"
    let mouse: CGMouseButton = right ? .right : .left
    let down: CGEventType = right ? .rightMouseDown : .leftMouseDown
    let up: CGEventType = right ? .rightMouseUp : .leftMouseUp
    for index in 1...count {
        guard let press = CGEvent(mouseEventSource: nil, mouseType: down, mouseCursorPosition: location, mouseButton: mouse),
              let release = CGEvent(mouseEventSource: nil, mouseType: up, mouseCursorPosition: location, mouseButton: mouse)
        else { throw DesktopError("The click could not be created.") }
        for event in [press, release] {
            event.setIntegerValueField(.mouseEventClickState, value: Int64(index))
            event.post(tap: .cghidEventTap)
        }
    }
}

func scroll(_ args: JSON) throws {
    let location = try point(args)
    guard let direction = args["direction"] as? String,
          ["up", "down", "left", "right"].contains(direction),
          let amount = args["amount"] as? Int, (1...100).contains(amount)
    else { throw DesktopError("Choose a direction and a scroll amount between 1 and 100 lines.") }
    let lines = Int32(amount)
    let vertical = direction == "up" ? lines : direction == "down" ? -lines : 0
    let horizontal = direction == "left" ? lines : direction == "right" ? -lines : 0
    guard let event = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2, wheel1: vertical, wheel2: horizontal, wheel3: 0)
    else { throw DesktopError("The scroll event could not be created.") }
    event.location = location
    event.post(tap: .cghidEventTap)
}

let keys: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20,
    "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29, "o": 31, "u": 32, "i": 34,
    "p": 35, "return": 36, "enter": 36, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46,
    "tab": 48, "space": 49, "backspace": 51, "escape": 53, "home": 115, "pageup": 116, "delete": 117,
    "end": 119, "pagedown": 121, "left": 123, "right": 124, "down": 125, "up": 126,
]
let modifiers: [String: CGEventFlags] = ["command": .maskCommand, "option": .maskAlternate, "control": .maskControl, "shift": .maskShift]

func postKey(_ code: CGKeyCode, flags: CGEventFlags = [], text: [UInt16]? = nil) throws {
    for down in [true, false] {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
        else { throw DesktopError("The key event could not be created.") }
        event.flags = flags
        if let text = text { event.keyboardSetUnicodeString(stringLength: text.count, unicodeString: text) }
        event.post(tap: .cghidEventTap)
    }
}

func pressKey(_ args: JSON) throws {
    let name = (args["key"] as? String ?? "").lowercased().replacingOccurrences(of: "arrow", with: "")
    guard let code = keys[name] else { throw DesktopError("Unsupported key. Use type_text for text.") }
    var flags: CGEventFlags = []
    for name in args["modifiers"] as? [String] ?? [] {
        guard let flag = modifiers[name.lowercased()] else { throw DesktopError("Unsupported modifier.") }
        flags.insert(flag)
    }
    try postKey(code, flags: flags)
}

func call(_ name: String, _ args: JSON) throws -> [JSON] {
    switch name {
    case "get_desktop_state":
        return try screenshot()
    case "get_screen_size":
        try requireScreen()
        let size = sizeResult()
        return [textBlock("Main display: \(size["width"] ?? 0) × \(size["height"] ?? 0).")]
    case "click", "scroll", "press_key", "type_text":
        try requireInput()
        switch name {
        case "click": try click(args)
        case "scroll": try scroll(args)
        case "press_key": try pressKey(args)
        default:
            guard let text = args["text"] as? String, !text.isEmpty, text.utf16.count <= 4_000
            else { throw DesktopError("Pass 1 to 4,000 characters.") }
            for scalar in text.unicodeScalars {
                if scalar == "\n" { try postKey(36) }
                else if scalar == "\t" { try postKey(48) }
                else { try postKey(0, text: Array(String(scalar).utf16)) }
            }
        }
        return [textBlock("Input sent. Read the main display to verify the result.")]
    default:
        throw DesktopError("Unknown desktop tool.")
    }
}

func answer(_ request: JSON, _ id: Any) -> JSON {
    let params = request["params"] as? JSON ?? [:]
    var reply: JSON = ["jsonrpc": "2.0", "id": id]
    switch request["method"] as? String {
    case "initialize":
        reply["result"] = [
            "protocolVersion": "2025-06-18", "capabilities": ["tools": [:]],
            "serverInfo": ["name": "OpenMausBot macOS Desktop", "version": "1.0.0"],
        ]
    case "ping": reply["result"] = JSON()
    case "tools/list": reply["result"] = ["tools": tools]
    case "tools/call":
        do {
            reply["result"] = ["content": try call(params["name"] as? String ?? "", params["arguments"] as? JSON ?? [:])]
        } catch let error as DesktopError {
            reply["result"] = ["isError": true, "content": [textBlock(error.message)]]
        } catch {
            reply["result"] = ["isError": true, "content": [textBlock("Local desktop control failed.")]]
        }
    default: reply["error"] = ["code": -32601, "message": "Method not found"]
    }
    return reply
}

func serve() throws {
    while let line = readLine() {
        guard line.utf8.count <= 256_000,
              let request = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? JSON,
              let id = request["id"] else { continue }
        let bytes = try JSONSerialization.data(withJSONObject: answer(request, id))
        FileHandle.standardOutput.write(bytes)
        FileHandle.standardOutput.write(Data([10]))
    }
}

func relay(_ input: Int32, to output: FileHandle) throws {
    var buffer = [UInt8](repeating: 0, count: 64_000)
    while true {
        let count = buffer.withUnsafeMutableBytes { Darwin.read(input, $0.baseAddress, $0.count) }
        if count == 0 { return }
        if count < 0 {
            if errno == EINTR { continue }
            throw DesktopError("The desktop connection could not be read.")
        }
        try output.write(contentsOf: Data(buffer.prefix(count)))
    }
}

func proxy(_ path: String) throws {
    var address = sockaddr_un()
    let bytes = Array(path.utf8CString)
    let capacity = MemoryLayout.size(ofValue: address.sun_path)
    guard bytes.count <= capacity else { throw DesktopError("The desktop socket path is too long.") }
    address.sun_family = sa_family_t(AF_UNIX)
    address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes.map(UInt8.init(bitPattern:))) }
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { throw DesktopError("The desktop connection could not open.") }
    defer { close(fd) }
    let addressLength = socklen_t(address.sun_len)
    let result = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, addressLength) }
    }
    guard result == 0 else { throw DesktopError("The desktop connection is unavailable.") }
    let remote = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
    DispatchQueue.global().async {
        try? relay(STDIN_FILENO, to: remote)
        shutdown(fd, SHUT_WR)
    }
    try relay(fd, to: FileHandle.standardOutput)
}

do {
    switch Array(CommandLine.arguments.dropFirst()) {
    case ["serve"]: try serve()
    case ["permissions", "status", "--json"]:
        let bytes = try JSONSerialization.data(withJSONObject: ["accessibility": AXIsProcessTrusted(), "screen_recording": CGPreflightScreenCaptureAccess()])
        FileHandle.standardOutput.write(bytes)
    case let args where args.count == 3 && args.prefix(2).elementsEqual(["mcp", "--socket"]):
        signal(SIGPIPE, SIG_IGN)
        try proxy(args[2])
    default:
        throw DesktopError("Unsupported desktop helper command.")
    }
} catch {
    FileHandle.standardError.write(Data(((error as? DesktopError)?.message ?? "The desktop helper failed.").utf8))
    exit(1)
}
