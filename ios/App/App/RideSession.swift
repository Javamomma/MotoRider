import AVFoundation
import AudioToolbox
import CallKit
import CoreLocation
import UIKit
import os

let rideLog = Logger(subsystem: "com.javamomma.zama", category: "ride")

/// Runs for as long as a ride does: follows the GPS, decides what to say (Guidance) and says it (RideVoice), with the
/// phone locked. iOS allows this because the app declares background location and audio, and shows its blue location marker.
/// Everything here happens on the main thread.
final class RideSession: NSObject, CLLocationManagerDelegate {
    static let shared = RideSession()

    var onFix: (([String: Any]) -> Void)?
    var onSignal: ((Bool) -> Void)?
    var onStopped: (([String: Any]) -> Void)?

    private let manager = CLLocationManager()
    private let voice = RideVoice()
    private var guide: Guidance?
    private var latest: GuidanceUpdate?
    private var latestSpeed = 0.0
    private(set) var latestFix: [String: Any]?
    private var watchdog: Timer?
    private var permission: [(Bool) -> Void] = []
    private var locating: [(CLLocation?) -> Void] = []

    private var heldForCall = false
    private var lost = false
    private var saidLost = false
    private var startedAt = Date()
    private var lastFixAt = Date()
    private var longestGap = 0.0
    private var batteryStart = -1
    private var startAlong = 0.0
    private var metresBefore = 0.0
    private var turnsBefore = 0
    private var announcedBefore = 0

    var active: Bool { return guide != nil }
    var preciseLocation: Bool { return manager.accuracyAuthorization == .fullAccuracy }

    override private init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBestForNavigation
        manager.activityType = .automotiveNavigation
        manager.pausesLocationUpdatesAutomatically = false
    }

    // MARK: permission

    func askPermission(_ done: @escaping (Bool) -> Void) {
        switch manager.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse:
            done(true)
        case .notDetermined:
            permission.append(done)
            manager.requestWhenInUseAuthorization()
        default:
            done(false)
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard manager.authorizationStatus != .notDetermined else { return }
        let waiting = permission
        permission = []
        let allowed = manager.authorizationStatus == .authorizedWhenInUse || manager.authorizationStatus == .authorizedAlways
        waiting.forEach { $0(allowed) }
    }

    /// One position, for planning.
    func locate(_ done: @escaping (CLLocation?) -> Void) {
        askPermission { allowed in
            guard allowed else { return done(nil) }
            if let recent = self.manager.location, Date().timeIntervalSince(recent.timestamp) < 60 { return done(recent) }
            self.locating.append(done)
            self.manager.requestLocation()
        }
    }

    private func located(_ place: CLLocation?) {
        let waiting = locating
        locating = []
        waiting.forEach { $0(place) }
    }

    // MARK: start and stop

    func start(_ newGuide: Guidance, muted: Bool) {
        if let old = guide {
            // A new route during the same ride.
            metresBefore += max(0, old.along - startAlong)
            turnsBefore += old.turns
            announcedBefore += old.announced
        } else {
            UIDevice.current.isBatteryMonitoringEnabled = true
            batteryStart = RideSession.battery()
            startedAt = Date()
            lastFixAt = startedAt
            longestGap = 0
            metresBefore = 0
            turnsBefore = 0
            announcedBefore = 0
            voice.spoken = 0
            lost = false
            saidLost = false
            heldForCall = false
            manager.allowsBackgroundLocationUpdates = true
            manager.showsBackgroundLocationIndicator = true
            manager.startUpdatingLocation()
            watchdog = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.checkSignal() }
        }
        guide = newGuide
        startAlong = newGuide.along
        latest = nil
        voice.muted = muted
        rideLog.notice("started, \(newGuide.total, privacy: .public) m")
    }

    var muted: Bool { return voice.muted }

    func setMuted(_ muted: Bool) {
        voice.muted = muted
        if muted { voice.hush() }
    }

    /// How the ride went: enough to tell whether every turn was spoken and what it cost in battery.
    @discardableResult
    func stop() -> [String: Any] {
        guard let g = guide else { return [:] }
        let end = RideSession.battery()
        let log: [String: Any] = [
            "seconds": Int(Date().timeIntervalSince(startedAt)),
            "metres": metresBefore + max(0, g.along - startAlong),
            "turns": turnsBefore + g.turns,
            "announced": announcedBefore + g.announced,
            "spoken": voice.spoken,
            "longestGapS": Int(longestGap),
            "batteryStart": batteryStart < 0 ? NSNull() : batteryStart,
            "batteryEnd": end < 0 ? NSNull() : end
        ]
        manager.stopUpdatingLocation()
        manager.allowsBackgroundLocationUpdates = false
        watchdog?.invalidate()
        watchdog = nil
        guide = nil
        latest = nil
        latestFix = nil
        voice.hush()
        rideLog.notice("ended \(String(describing: log), privacy: .public)")
        return log
    }

    private static func battery() -> Int {
        let level = UIDevice.current.batteryLevel
        return level < 0 ? -1 : Int((level * 100).rounded())
    }

    // MARK: every second

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        located(locations.last)
        guard let l = locations.last, let g = guide, l.horizontalAccuracy >= 0 else { return }
        let now = Date()
        // The first answer can be an old position from before the ride.
        if latest == nil && now.timeIntervalSince(l.timestamp) > 10 { return }
        if latest != nil { longestGap = max(longestGap, now.timeIntervalSince(lastFixAt)) }
        lastFixAt = now
        let speed: Double? = l.speed >= 0 ? l.speed : nil
        let heading: Double? = l.course >= 0 ? l.course : nil
        latestSpeed = speed ?? 0
        let u = g.update(lat: l.coordinate.latitude, lon: l.coordinate.longitude, speed: speed, heading: heading, accuracy: l.horizontalAccuracy)
        latest = u

        if lost {
            lost = false
            onSignal?(false)
        }
        if let text = u.speak {
            prompt(text, u.cue ?? "")
        } else if saidLost {
            prompt("G P S is back. " + g.describe(u.nextIndex, u.distanceToNext, now: u.now, speed: latestSpeed), "back")
        } else if heldForCall && !voice.inCall {
            // Something was held back during a call: catch the rider up with where things stand now.
            if u.offRoute {
                prompt("You are off the route.", "off")
            } else {
                prompt(g.describe(u.nextIndex, u.distanceToNext, now: u.now, speed: latestSpeed), "back")
            }
        }
        saidLost = false

        let fix: [String: Any] = [
            "lat": l.coordinate.latitude,
            "lon": l.coordinate.longitude,
            "speed": speed ?? NSNull(),
            "heading": heading ?? NSNull(),
            "accuracy": l.horizontalAccuracy,
            "along": u.along
        ]
        latestFix = fix
        onFix?(fix)

        if u.cue == "arrive" {
            DispatchQueue.main.asyncAfter(deadline: .now() + 120) { [weak self, weak g] in
                guard let self = self, let g = g, self.guide === g else { return }
                let log = self.stop()
                self.onStopped?(log)
            }
        }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        located(nil)
        rideLog.error("location: \(error.localizedDescription, privacy: .public)")
    }

    private func checkSignal() {
        let quiet = Date().timeIntervalSince(lastFixAt)
        if quiet > 20 && !lost {
            lost = true
            onSignal?(true)
        }
        // Riders can't see a locked phone, so tell them why it has gone quiet. Not before the first fix: they are still parked.
        if quiet > 45, !saidLost, let u = latest, !u.arrived {
            saidLost = true
            prompt("G P S signal lost.", "soon")
        }
    }

    private func prompt(_ text: String, _ cue: String) {
        voice.buzz(cue)
        if voice.inCall {
            rideLog.notice("held for a call [\(cue, privacy: .public)] \(text, privacy: .public)")
            heldForCall = true
            return
        }
        rideLog.notice("say [\(cue, privacy: .public)] \(text, privacy: .public)")
        heldForCall = false
        voice.say(text, cue)
    }
}

/// Chime, spoken words and vibration. Music is turned down while it speaks; a phone call is never talked over.
final class RideVoice: NSObject, AVSpeechSynthesizerDelegate, AVAudioPlayerDelegate {
    private let synth = AVSpeechSynthesizer()
    private let calls = CXCallObserver()
    private var chimes: [String: AVAudioPlayer] = [:]
    private var afterChime: String?
    var muted = false
    /// Prompts heard to the end.
    var spoken = 0

    var inCall: Bool { return calls.calls.contains { !$0.hasEnded } }

    override init() {
        super.init()
        synth.delegate = self
        for name in ["turn", "off"] {
            guard let url = Bundle.main.url(forResource: name, withExtension: "wav", subdirectory: "public/sounds"),
                  let player = try? AVAudioPlayer(contentsOf: url) else { continue }
            player.delegate = self
            chimes[name] = player
        }
    }

    func buzz(_ cue: String) {
        // The only vibration iOS allows while the phone is locked.
        if cue == "turn" || cue == "off" { AudioServicesPlaySystemSound(kSystemSoundID_Vibrate) }
    }

    func say(_ text: String, _ cue: String) {
        if muted { return }
        let audio = AVAudioSession.sharedInstance()
        do {
            try audio.setCategory(.playback, mode: .voicePrompt, options: [.duckOthers, .interruptSpokenAudioAndMixWithOthers])
            try audio.setActive(true)
        } catch {
            rideLog.error("audio: \(error.localizedDescription, privacy: .public)")
        }
        // An early warning waits its turn; anything else is about right now and cuts in.
        if cue == "soon" {
            if afterChime == nil { speak(text) }
            return
        }
        afterChime = nil
        if synth.isSpeaking { synth.stopSpeaking(at: .immediate) }
        if let chime = chimes[cue == "off" ? "off" : "turn"] {
            chime.currentTime = 0
            if chime.play() {
                afterChime = text
                return
            }
        }
        speak(text)
    }

    private func speak(_ text: String) {
        let words = AVSpeechUtterance(string: text)
        words.voice = AVSpeechSynthesisVoice(language: "en-US") // directions come in English
        synth.speak(words)
    }

    func hush() {
        afterChime = nil
        chimes.values.forEach { $0.stop() }
        synth.stopSpeaking(at: .immediate)
        letGo()
    }

    /// Gives music its volume back.
    private func letGo() {
        guard !synth.isSpeaking, afterChime == nil else { return }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        guard let text = afterChime else { return }
        afterChime = nil
        speak(text)
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        DispatchQueue.main.async {
            self.spoken += 1
            rideLog.notice("heard \(self.spoken, privacy: .public)")
            self.letGo()
        }
    }
}
