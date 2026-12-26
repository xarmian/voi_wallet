import ExpoModulesCore
import Foundation

private let voiProcessSessionId = UUID().uuidString

// Process-wide, so it outlives a JavaScript restart. Locked, because the old and
// the new JavaScript runtime can overlap for a moment.
private let startLinkLock = NSLock()
private var startLinkTaken = false

private func takeStartLink() -> Bool {
  startLinkLock.lock()
  defer { startLinkLock.unlock() }
  if startLinkTaken { return false }
  startLinkTaken = true
  return true
}

public class VoiProcessSessionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("VoiProcessSession")
    Constants(["id": voiProcessSessionId])
    Function("getId") { voiProcessSessionId }
    // True the first time in this process, false after that.
    Function("takeStartLink") { takeStartLink() }
  }
}
