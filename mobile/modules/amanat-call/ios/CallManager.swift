import AVFoundation
import CallKit
import Foundation
import PushKit
import Security

// Входящий звонок с домофона — как обычный звонок iPhone (CallKit). Приходит VoIP-пушем (PushKit),
// поэтому звонит и когда приложение закрыто. «Ответить» → приложение открывает свой экран разговора
// (WebView с SIP), а звонок CallKit мы снимаем, чтобы звук и микрофон достались экрану разговора.
// «Отклонить» → сразу сообщаем серверу (сами, без JS: приложение может быть ещё не запущено).
final class CallManager: NSObject, PKPushRegistryDelegate, CXProviderDelegate {
  static let shared = CallManager()

  private var registry: PKPushRegistry?
  private let provider: CXProvider
  private var calls: [UUID: [String: Any]] = [:]  // звонки, которые сейчас показаны
  private var answered: Set<UUID> = []
  private(set) var voipToken: String?
  private(set) var pendingAnswer: [String: Any]?   // ответили, пока JS ещё не слушал
  var emit: ((String, [String: Any]) -> Void)?

  private override init() {
    let cfg = CXProviderConfiguration()
    cfg.supportsVideo = true                  // видеозвонок: после «Ответить» iOS сразу открывает приложение
    cfg.maximumCallGroups = 1
    cfg.maximumCallsPerCallGroup = 1
    cfg.supportedHandleTypes = [.generic]
    cfg.includesCallsInRecents = false
    provider = CXProvider(configuration: cfg)
    super.init()
    provider.setDelegate(self, queue: nil)
  }

  func start() {
    guard registry == nil else { return }
    let r = PKPushRegistry(queue: .main)
    r.delegate = self
    r.desiredPushTypes = [.voIP]
    registry = r
  }

  // id звонка с сервера — UUID; одинаковый UUID не даёт показать один звонок дважды (push + опрос)
  private func uuid(_ callId: String) -> UUID { UUID(uuidString: callId) ?? UUID() }

  // ---------- PushKit ----------
  func pushRegistry(_ registry: PKPushRegistry, didUpdate credentials: PKPushCredentials, for type: PKPushType) {
    let t = credentials.token.map { String(format: "%02x", $0) }.joined()
    voipToken = t
    emit?("onToken", ["token": t, "platform": "ios-voip"])
  }

  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) { voipToken = nil }

  func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType, completion: @escaping () -> Void) {
    let d = payload.dictionaryPayload as? [String: Any] ?? [:]
    let callId = d["callId"] as? String ?? UUID().uuidString
    let u = uuid(callId)
    if (d["type"] as? String) == "call-end" {
      if calls[u] != nil { finish(u, reason: .remoteEnded); completion(); return }
      // iOS требует показать звонок на каждый VoIP push — показываем и сразу завершаем
      report(u, d) { self.finish(u, reason: .remoteEnded); completion() }
      return
    }
    report(u, d) { completion() }
  }

  // ---------- показать / снять звонок ----------
  func report(_ u: UUID, _ d: [String: Any], done: (() -> Void)? = nil) {
    let door = (d["doorName"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "Домофон"
    let test = (d["test"] as? String) == "1" || (d["test"] as? Bool) == true
    let upd = CXCallUpdate()
    upd.remoteHandle = CXHandle(type: .generic, value: door)
    upd.localizedCallerName = test ? "Тест: \(door)" : door
    upd.hasVideo = true
    upd.supportsHolding = false
    upd.supportsGrouping = false
    upd.supportsUngrouping = false
    upd.supportsDTMF = false
    if calls[u] == nil { calls[u] = d }
    provider.reportNewIncomingCall(with: u, update: upd) { err in
      if let e = err as? CXErrorCodeIncomingCallError, e.code != .callUUIDAlreadyExists { self.calls[u] = nil }
      done?()
    }
  }

  func showIncoming(_ d: [String: Any]) {
    guard let id = d["callId"] as? String else { return }
    report(uuid(id), d)
  }

  // экран разговора в приложении открыт — звонок iOS больше не нужен (без «Отклонить» на сервер)
  func endCall(_ callId: String) {
    let u = uuid(callId)
    if calls[u] != nil { finish(u, reason: .answeredElsewhere) }
  }

  private func finish(_ u: UUID, reason: CXCallEndedReason) {
    provider.reportCall(with: u, endedAt: nil, reason: reason)
    calls[u] = nil
    answered.remove(u)
  }

  func takeAnswer() -> [String: Any]? { defer { pendingAnswer = nil }; return pendingAnswer }

  // ---------- CXProviderDelegate ----------
  func providerDidReset(_ provider: CXProvider) { calls.removeAll(); answered.removeAll() }

  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    guard let d = calls[action.callUUID] else { action.fail(); return }
    answered.insert(action.callUUID)
    pendingAnswer = d
    if let emit = emit { emit("onAnswer", d); pendingAnswer = nil }
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    let d = calls[action.callUUID]
    calls[action.callUUID] = nil
    answered.remove(action.callUUID)
    action.fulfill()
    guard let d = d, let callId = d["callId"] as? String else { return }
    if pendingAnswer?["callId"] as? String == callId { pendingAnswer = nil }
    emit?("onEnd", ["callId": callId])
    Self.post("calls/\(callId)/hangup")  // «Отклонить» или «Завершить» на экране iOS
  }

  func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {}
  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {}

  // ---------- запрос к серверу без JS ----------
  static func post(_ path: String) {
    guard let auth = Auth.load(), let url = URL(string: "\(auth.api)/api/app/\(path)") else { return }
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.setValue("Bearer \(auth.token)", forHTTPHeaderField: "Authorization")
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = Data("{}".utf8)
    req.timeoutInterval = 10
    URLSession.shared.dataTask(with: req).resume()
  }
}

// адрес сервера и токен жителя — в Keychain (доступны и до разблокировки после первой, как у звонков)
enum Auth {
  private static let service = "kg.amanat.call"
  private static let account = "auth"

  static func save(api: String, token: String) {
    guard let data = try? JSONSerialization.data(withJSONObject: ["api": api, "token": token]) else { return }
    clear()
    let q: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account,
      kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    SecItemAdd(q as CFDictionary, nil)
  }

  static func load() -> (api: String, token: String)? {
    let q: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account,
      kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var out: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data,
          let o = try? JSONSerialization.jsonObject(with: data) as? [String: String],
          let api = o["api"], let token = o["token"] else { return nil }
    return (api, token)
  }

  static func clear() {
    let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    SecItemDelete(q as CFDictionary)
  }
}
