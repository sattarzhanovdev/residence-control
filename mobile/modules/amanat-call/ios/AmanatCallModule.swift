import ExpoModulesCore

public class AmanatCallModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AmanatCall")
    Events("onAnswer", "onEnd", "onToken")

    OnStartObserving {
      CallManager.shared.emit = { [weak self] name, body in self?.sendEvent(name, body) }
    }
    OnStopObserving {
      CallManager.shared.emit = nil
    }

    Function("getPushToken") { () -> [String: String]? in
      CallManager.shared.start()
      guard let t = CallManager.shared.voipToken else { return nil }
      return ["token": t, "platform": "ios-voip"]
    }
    Function("setAuth") { (api: String, token: String) in Auth.save(api: api, token: token) }
    Function("clearAuth") { Auth.clear() }
    Function("showIncoming") { (call: [String: Any]) in
      DispatchQueue.main.async { CallManager.shared.showIncoming(call) }
    }
    Function("endCall") { (callId: String) in
      DispatchQueue.main.async { CallManager.shared.endCall(callId) }
    }
    Function("takeAnsweredCall") { () -> [String: Any]? in CallManager.shared.takeAnswer() }
    AsyncFunction("requestPermissions") { () -> Bool in true }
  }
}
