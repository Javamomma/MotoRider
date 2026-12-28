// Replays the drives recorded by scripts/guidance-vectors.mjs: the iPhone's guidance must do exactly what the website's does.
//   swiftc -O ios/GuidanceCheck/main.swift ios/App/App/Guidance.swift -o guidance-check && ./guidance-check guidance-vectors.json
import Foundation

func fail(_ message: String) -> Never {
    print("FAIL \(message)")
    exit(1)
}

guard CommandLine.arguments.count > 1,
      let data = FileManager.default.contents(atPath: CommandLine.arguments[1]),
      let cases = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]], !cases.isEmpty else { fail("no recorded drives") }

var total = 0
for drive in cases {
    let name = drive["name"] as! String
    guard let g = Guidance.from(route: drive["route"] as! [String: Any], units: drive["units"] as! String, opening: "Ride started.", along: 0) else { fail("\(name): bad route") }
    let fixes = drive["fixes"] as! [[Any]], expected = drive["expected"] as! [[Any]]
    for (i, f) in fixes.enumerated() {
        func num(_ k: Int) -> Double? { return (f[k] as? NSNumber)?.doubleValue }
        let u = g.update(lat: num(0)!, lon: num(1)!, speed: num(2), heading: num(3), accuracy: num(4))
        let e = expected[i]
        func int(_ k: Int) -> Int { return (e[k] as! NSNumber).intValue }
        let same = abs((e[0] as! NSNumber).doubleValue - u.along) < 0.05 && int(1) == u.nextIndex && (int(2) == 1) == u.offRoute
            && (int(3) == 1) == u.now && (int(4) == 1) == u.arrived && e[5] as! String == u.cue ?? "" && e[6] as! String == u.speak ?? ""
            && int(7) == g.turns && int(8) == g.announced
        if !same { fail("\(name), fix \(i): expected \(e), got \(u), turns \(g.turns), announced \(g.announced)") }
        total += 1
    }
}
print("ok: \(cases.count) drives, \(total) fixes, same as the website")
