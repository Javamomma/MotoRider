import Capacitor
import UIKit

/// The bridge between the page (js/ride.js) and RideSession.
@objc(RidePlugin)
public class RidePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "RidePlugin"
    public let jsName = "Ride"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "locate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setMuted", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise)
    ]

    private var session: RideSession { return RideSession.shared }

    override public func load() {
        DispatchQueue.main.async {
            self.session.onFix = { [weak self] fix in
                // The page is frozen while the phone is locked: don't pile up messages, it gets the latest on return.
                if UIApplication.shared.applicationState != .background { self?.notifyListeners("fix", data: fix) }
            }
            self.session.onSignal = { [weak self] lost in self?.notifyListeners("signal", data: ["lost": lost]) }
            self.session.onStopped = { [weak self] log in self?.notifyListeners("stopped", data: log) }
        }
        NotificationCenter.default.addObserver(self, selector: #selector(returned), name: UIApplication.willEnterForegroundNotification, object: nil)
    }

    @objc private func returned() {
        if let fix = session.latestFix { notifyListeners("fix", data: fix) }
    }

    @objc func start(_ call: CAPPluginCall) {
        guard let route = call.options["route"] as? [String: Any],
              let guide = Guidance.from(route: route, units: call.getString("units", "mi"), opening: call.getString("opening", "Ride started."), along: call.getDouble("along", 0)) else {
            call.reject("Guidance could not start: no route")
            return
        }
        let muted = call.getBool("muted", false)
        DispatchQueue.main.async {
            self.session.askPermission { allowed in
                guard allowed else {
                    call.reject("ZAMA needs your location to guide you. Allow it in Settings, under ZAMA, Location.")
                    return
                }
                guard self.session.preciseLocation else {
                    call.reject("ZAMA needs your precise location to guide you. Turn it on in Settings, under ZAMA, Location.")
                    return
                }
                self.session.start(guide, muted: muted)
                let warnings = ProcessInfo.processInfo.isLowPowerModeEnabled ? ["Low Power Mode is on. If directions stop, turn it off."] : []
                call.resolve(["warnings": warnings])
            }
        }
    }

    /// Where am I? Asked here rather than in the page, where iOS would ask permission a second time, for "localhost".
    @objc func locate(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.session.locate { place in
                guard let place = place else {
                    call.reject("Could not get your location. Allow it in Settings, under ZAMA, Location.")
                    return
                }
                call.resolve(["lat": place.coordinate.latitude, "lon": place.coordinate.longitude])
            }
        }
    }

    @objc func setMuted(_ call: CAPPluginCall) {
        let muted = call.getBool("muted", false)
        DispatchQueue.main.async {
            self.session.setMuted(muted)
            call.resolve()
        }
    }

    /// Is a ride going on? The page asks when it (re)loads.
    @objc func status(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            var data: [String: Any] = ["active": self.session.active, "muted": self.session.muted]
            if let fix = self.session.latestFix { data["fix"] = fix }
            call.resolve(data)
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(self.session.stop()) }
    }
}

/// The app's one screen: Capacitor's web view, with ZAMA's own plugin added.
class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(RidePlugin())
        #if targetEnvironment(simulator)
        runTestScript()
        #endif
    }

    #if targetEnvironment(simulator)
    /// For tests/phone/iphone.mjs, which can't tap the simulated phone's screen: runs a script in the page once it has loaded.
    private func runTestScript() {
        guard let path = ProcessInfo.processInfo.environment["ZAMA_TEST_SCRIPT"],
              let script = try? String(contentsOfFile: path, encoding: .utf8) else { return }
        // The first start of a simulator is slow: wait for the page to be there.
        Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { timer in
            self.webView?.evaluateJavaScript("document.readyState === 'complete' && !!document.querySelector('#btn-go')?.onclick") { ready, _ in
                guard ready as? Bool == true, timer.isValid else { return }
                timer.invalidate()
                self.webView?.evaluateJavaScript(script) { result, error in
                    rideLog.notice("test script: \(String(describing: result), privacy: .public) \(error?.localizedDescription ?? "", privacy: .public)")
                }
            }
        }
    }
    #endif
}
