import AppKit
import CoreGraphics
import Foundation
let args = CommandLine.arguments
if args.count != 7 { fatalError("Expected pid, action, and four coordinates") }
guard let pid = Int32(args[1]), let x1 = Double(args[3]), let y1 = Double(args[4]), let x2 = Double(args[5]), let y2 = Double(args[6]) else { fatalError("Invalid pointer input") }
guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { fatalError("Test Chrome is not frontmost") }
let a = CGPoint(x:x1, y:y1), b = CGPoint(x:x2, y:y2)
guard let down = CGEvent(mouseEventSource:nil, mouseType:.leftMouseDown, mouseCursorPosition:a, mouseButton:.left), let up = CGEvent(mouseEventSource:nil, mouseType:.leftMouseUp, mouseCursorPosition:b, mouseButton:.left) else { fatalError("Cannot create pointer input") }
down.post(tap:.cghidEventTap)
if args[2] == "drag" {
  for step in 1...10 {
    let t = Double(step)/10
    let point = CGPoint(x:x1+(x2-x1)*t, y:y1+(y2-y1)*t)
    guard let drag = CGEvent(mouseEventSource:nil, mouseType:.leftMouseDragged, mouseCursorPosition:point, mouseButton:.left) else { fatalError("Cannot create drag") }
    drag.post(tap:.cghidEventTap)
    usleep(10000)
  }
} else if args[2] != "click" { fatalError("Unknown pointer action") }
up.post(tap:.cghidEventTap)
