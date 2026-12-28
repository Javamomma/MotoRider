import Foundation

/// Turn-by-turn guidance, spoken by RideSession while the phone is locked.
/// A copy of js/nav.js (see the comments there); ios/GuidanceCheck checks the two against each other. Change them together.
/// Only Foundation here, so it can be tested without a phone.
struct Maneuver {
    let type: Int
    let idx: Int
    let instruction: String
    let alert: String
    let pre: String
    var isArrival: Bool { return type >= 4 && type <= 6 }
}

struct GuidanceUpdate {
    var along = 0.0
    var distanceToNext = 0.0
    var remaining = 0.0
    var nextIndex = 0
    var offRoute = false
    var now = false
    var arrived = false
    /// What to say, and what kind of prompt it is: start, soon, turn, off, back or arrive.
    var speak: String?
    var cue: String?
}

final class Guidance {
    private static let offRouteM = 80.0
    private static let maxToleranceM = 150.0
    private static let offRouteFixes = 3
    private static let behindM = 60.0
    private static let skipAheadM = 1500.0
    private static let earthM = 6371008.8
    private static let mPerDeg = earthM * Double.pi / 180

    private let lat: [Double]
    private let lon: [Double]
    private let cum: [Double]
    private let at: [Double]
    let maneuvers: [Maneuver]
    private let units: String
    private let opening: String
    let total: Double

    private(set) var along: Double
    private(set) var turns = 0
    private(set) var announced = 0
    private var joined = false
    private var opened = false
    private var wasOff = false
    private var arrived = false
    private var offCount = 0
    private var farCount = 0
    private var farAlong = 0.0
    private var early = Set<Int>()
    private var late = Set<Int>()

    /// coords is lat, lon, lat, lon…
    init?(coords: [Double], maneuvers: [Maneuver], units: String, opening: String, along: Double) {
        let n = coords.count / 2
        guard n >= 2, !maneuvers.isEmpty else { return nil }
        var la = [Double](), lo = [Double](), cu = [Double]()
        for i in 0..<n {
            la.append(coords[2 * i])
            lo.append(coords[2 * i + 1])
            cu.append(i == 0 ? 0 : cu[i - 1] + Guidance.haversine(la[i - 1], lo[i - 1], la[i], lo[i]))
        }
        lat = la
        lon = lo
        cum = cu
        total = cu[n - 1]
        at = maneuvers.map { cu[min($0.idx, n - 1)] }
        self.maneuvers = maneuvers
        self.units = units
        self.opening = opening
        self.along = along
    }

    static func lateAlertM(_ speed: Double) -> Double { return min(300, max(120, speed * 8)) }
    static func earlyAlertM(_ speed: Double) -> Double { return min(1600, max(800, speed * 35)) }

    /// speed (m/s), heading (degrees) and accuracy (m) are nil when the phone does not know them.
    func update(lat pLat: Double, lon pLon: Double, speed: Double?, heading: Double?, accuracy: Double?) -> GuidanceUpdate {
        let v = max(0, speed ?? 0)
        let before = along
        let acc = accuracy ?? 0
        if acc <= Guidance.maxToleranceM {
            let tol = max(Guidance.offRouteM, acc)
            let near = match(pLat, pLon, from: along - Guidance.behindM, to: along + max(250, v * 10), perMetre: 0.05, heading: nil)
            if near.distance <= tol {
                settle(max(along, near.along))
            } else {
                offCount += 1
                let far = match(pLat, pLon, from: 0, to: total, perMetre: 0.002, heading: v >= 3 ? heading : nil)
                if far.distance <= tol {
                    let ahead = far.along - along
                    farCount = farCount > 0 && abs(far.along - farAlong) < 300 ? farCount + 1 : 1
                    farAlong = far.along
                    if !joined || (ahead >= 0 && ahead <= Guidance.skipAheadM) || farCount >= Guidance.offRouteFixes { rejoin(far.along) }
                } else {
                    farCount = 0
                }
            }
        }

        var u = GuidanceUpdate()
        u.offRoute = offCount >= Guidance.offRouteFixes || (!joined && offCount > 0)
        let count = at.count
        let nextIndex = at.firstIndex { $0 > along + 1 } ?? count - 1
        for i in 0..<count where i > 0 && i < count - 1 && at[i] > before + 1 && at[i] <= along + 1 {
            turns += 1
            if late.contains(i) { announced += 1 }
        }
        u.along = along
        u.nextIndex = nextIndex
        u.distanceToNext = max(0, at[nextIndex] - along)
        u.remaining = max(0, total - along)
        let last = nextIndex == count - 1
        u.now = !u.offRoute && u.distanceToNext <= Guidance.lateAlertM(v)

        if !opened {
            opened = true
            u.cue = "start"
            if u.offRoute {
                u.speak = "\(opening) Head for the start of the route."
            } else if u.now && !last {
                u.speak = "\(opening) \(sayTurn(nextIndex, v))"
            } else if along < 50 {
                u.speak = "\(opening) \(maneuvers[0].pre)"
            } else {
                u.speak = "\(opening) \(describe(nextIndex, u.distanceToNext, now: u.now, speed: v))"
                if u.distanceToNext <= Guidance.earlyAlertM(v) { early.insert(nextIndex) }
            }
        } else if u.offRoute {
            if !wasOff && joined {
                u.cue = "off"
                u.speak = "You are off the route."
            }
        } else if last && u.remaining < 40 {
            if !arrived {
                arrived = true
                u.cue = "arrive"
                u.speak = "You have arrived. Enjoy!"
            }
        } else if u.now && !last && !late.contains(nextIndex) {
            u.cue = "turn"
            u.speak = sayTurn(nextIndex, v)
        } else if wasOff {
            u.cue = "back"
            u.speak = "Back on the route. \(describe(nextIndex, u.distanceToNext, now: u.now, speed: v))"
            if u.distanceToNext <= Guidance.earlyAlertM(v) { early.insert(nextIndex) }
        } else if u.distanceToNext <= Guidance.earlyAlertM(v) && u.distanceToNext > Guidance.lateAlertM(v) * 2 && !early.contains(nextIndex) {
            early.insert(nextIndex)
            u.cue = "soon"
            u.speak = describe(nextIndex, u.distanceToNext, now: false, speed: 0)
        }
        wasOff = u.offRoute
        u.arrived = arrived
        return u
    }

    private func match(_ pLat: Double, _ pLon: Double, from: Double, to: Double, perMetre: Double, heading: Double?) -> (distance: Double, along: Double) {
        let k = Guidance.mPerDeg
        let kx = cos(pLat * Double.pi / 180) * k
        var cost = Double.infinity, distance = Double.infinity, best = -1.0
        for i in 0..<(cum.count - 1) {
            if cum[i + 1] < from { continue }
            if cum[i] > to { break }
            let ax = (lon[i] - pLon) * kx, ay = (lat[i] - pLat) * k
            let dx = (lon[i + 1] - lon[i]) * kx, dy = (lat[i + 1] - lat[i]) * k
            let len2 = dx * dx + dy * dy
            if let h = heading, len2 > 0 {
                let road = atan2(dx, dy) * 180 / Double.pi
                let turn = (road - h + 540).truncatingRemainder(dividingBy: 360)
                let diff = abs((turn + 360).truncatingRemainder(dividingBy: 360) - 180)
                if diff > 60 { continue }
            }
            let t = len2 > 0 ? min(1, max(0, -(ax * dx + ay * dy) / len2)) : 0
            let d = hypot(ax + t * dx, ay + t * dy)
            let a = cum[i] + t * (cum[i + 1] - cum[i])
            let c = d + min(60, abs(a - along) * perMetre)
            if c < cost {
                cost = c
                distance = d
                best = a
            }
        }
        return (distance, best)
    }

    private func settle(_ metres: Double) {
        along = metres
        joined = true
        offCount = 0
        farCount = 0
    }

    private func rejoin(_ metres: Double) {
        early = early.filter { at[$0] <= metres }
        late = late.filter { at[$0] <= metres }
        settle(metres)
    }

    private func groupEnd(_ i: Int, _ speed: Double) -> Int {
        let gap = max(35, speed * 2)
        var j = i
        while j + 1 < at.count && at[j + 1] - at[j] <= gap { j += 1 }
        return j
    }

    private func turnText(_ i: Int, _ speed: Double) -> String {
        var text = maneuvers[i].pre
        var j = i + 1
        while j <= groupEnd(i, speed) {
            if !maneuvers[j - 1].pre.contains(" Then ") { text += " " + maneuvers[j].pre }
            j += 1
        }
        return text
    }

    private func sayTurn(_ i: Int, _ speed: Double) -> String {
        for j in i...groupEnd(i, speed) {
            late.insert(j)
            early.insert(j)
        }
        return turnText(i, speed)
    }

    /// The coming turn in words, at any distance. Also used to catch the rider up after a phone call.
    func describe(_ i: Int, _ distance: Double, now: Bool, speed: Double) -> String {
        let m = maneuvers[i]
        if now && !m.isArrival { return turnText(i, speed) }
        return "In \(Guidance.spokenDistance(distance, units)), \(m.alert.prefix(1).lowercased() + m.alert.dropFirst())"
    }

    private static func rounded(_ x: Double) -> Int { return Int(floor(x + 0.5)) }

    private static func counted(_ value: Double, _ unit: String) -> String {
        let tenths = rounded(value * 10)
        let n = tenths % 10 == 0 ? "\(tenths / 10)" : "\(tenths / 10).\(tenths % 10)"
        return "\(n) \(unit)\(n == "1" ? "" : "s")"
    }

    static func spokenDistance(_ m: Double, _ units: String) -> String {
        if units == "km" { return m >= 950 ? counted(m / 1000, "kilometer") : "\(max(50, rounded(m / 50) * 50)) meters" }
        let mi = m / 1609.344
        if mi >= 0.6 { return counted(mi, "mile") }
        if mi >= 0.4 { return "half a mile" }
        if mi >= 0.2 { return "a quarter mile" }
        return "\(max(100, rounded(m * 3.28084 / 100) * 100)) feet"
    }

    private static func haversine(_ la1: Double, _ lo1: Double, _ la2: Double, _ lo2: Double) -> Double {
        let r = Double.pi / 180
        let a = sin((la2 - la1) * r / 2), b = sin((lo2 - lo1) * r / 2)
        let h = a * a + cos(la1 * r) * cos(la2 * r) * b * b
        return 2 * earthM * asin(min(1, h.squareRoot()))
    }
}

extension Guidance {
    /// From the message the web side sends (nativeRoute in js/ride.js).
    static func from(route: [String: Any], units: String, opening: String, along: Double) -> Guidance? {
        guard let coords = (route["coords"] as? [NSNumber])?.map({ $0.doubleValue }),
              let list = route["maneuvers"] as? [[String: Any]] else { return nil }
        let maneuvers = list.map { m in
            Maneuver(type: (m["type"] as? NSNumber)?.intValue ?? 0,
                     idx: (m["idx"] as? NSNumber)?.intValue ?? 0,
                     instruction: m["instruction"] as? String ?? "",
                     alert: m["alert"] as? String ?? "",
                     pre: m["pre"] as? String ?? "")
        }
        return Guidance(coords: coords, maneuvers: maneuvers, units: units, opening: opening, along: along)
    }
}
