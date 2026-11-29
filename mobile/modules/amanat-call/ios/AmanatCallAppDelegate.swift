import ExpoModulesCore

// PushKit нужно подключить сразу при запуске: iOS будит приложение VoIP-пушем ещё до того, как запустится JS.
public class AmanatCallAppDelegate: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    CallManager.shared.start()
    return true
  }
}
