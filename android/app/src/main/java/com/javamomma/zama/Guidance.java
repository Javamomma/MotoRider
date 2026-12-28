package com.javamomma.zama;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Set;

/**
 * Turn-by-turn guidance, spoken by RideService while the phone is locked.
 * A copy of js/nav.js (see the comments there); GuidanceTest checks the two against each other. Change them together.
 * No Android classes here, so it can be tested without a phone.
 */
public class Guidance {
    private static final double OFF_ROUTE_M = 80;
    private static final double MAX_TOLERANCE_M = 150;
    private static final int OFF_ROUTE_FIXES = 3;
    private static final double BEHIND_M = 60;
    private static final double SKIP_AHEAD_M = 1500;
    private static final double EARTH_M = 6371008.8;
    private static final double M_PER_DEG = EARTH_M * Math.PI / 180;

    public static class Maneuver {
        public final int type;
        public final int idx;
        public final String instruction;
        public final String alert;
        public final String pre;

        public Maneuver(int type, int idx, String instruction, String alert, String pre) {
            this.type = type;
            this.idx = idx;
            this.instruction = instruction;
            this.alert = alert;
            this.pre = pre;
        }

        boolean isArrival() {
            return type >= 4 && type <= 6;
        }
    }

    public static class Update {
        public double along;
        public double distanceToNext;
        public double remaining;
        public int nextIndex;
        public Maneuver next;
        public boolean offRoute;
        public boolean now;
        public boolean arrived;
        /** What to say, or null; and what kind of prompt it is: start, soon, turn, off, back or arrive. */
        public String speak;
        public String cue;
    }

    private final double[] lat;
    private final double[] lon;
    private final double[] cum;
    private final double[] at;
    private final List<Maneuver> maneuvers;
    private final String units;
    private final String opening;
    public final double total;

    public double along;
    public int turns;
    public int announced;
    private boolean joined;
    private boolean opened;
    private boolean wasOff;
    private boolean arrived;
    private int offCount;
    private int farCount;
    private double farAlong;
    private final Set<Integer> early = new HashSet<>();
    private final Set<Integer> late = new HashSet<>();

    /** coords is lat, lon, lat, lon… */
    public Guidance(double[] coords, List<Maneuver> maneuvers, String units, String opening, double along) {
        int n = coords.length / 2;
        lat = new double[n];
        lon = new double[n];
        cum = new double[n];
        for (int i = 0; i < n; i++) {
            lat[i] = coords[2 * i];
            lon[i] = coords[2 * i + 1];
            if (i > 0) cum[i] = cum[i - 1] + haversine(lat[i - 1], lon[i - 1], lat[i], lon[i]);
        }
        this.maneuvers = new ArrayList<>(maneuvers);
        this.units = units;
        this.opening = opening;
        this.along = along;
        total = cum[n - 1];
        at = new double[maneuvers.size()];
        for (int i = 0; i < at.length; i++) at[i] = cum[Math.min(maneuvers.get(i).idx, n - 1)];
    }

    public static double lateAlertM(double speed) {
        return Math.min(300, Math.max(120, speed * 8));
    }

    public static double earlyAlertM(double speed) {
        return Math.min(1600, Math.max(800, speed * 35));
    }

    /** speed (m/s), heading (degrees) and accuracy (m) are NaN when the phone does not know them. */
    public Update update(double pLat, double pLon, double speed, double heading, double accuracy) {
        double v = speed > 0 ? speed : 0;
        double before = along;
        if (!(accuracy > MAX_TOLERANCE_M)) {
            double tol = Math.max(OFF_ROUTE_M, Double.isNaN(accuracy) ? 0 : accuracy);
            double[] near = match(pLat, pLon, along - BEHIND_M, along + Math.max(250, v * 10), 0.05, 60, Double.NaN);
            if (near[0] <= tol) {
                settle(Math.max(along, near[1]));
            } else {
                offCount++;
                double[] far = match(pLat, pLon, 0, total, 0.002, 60, v >= 3 ? heading : Double.NaN);
                if (far[0] <= tol) {
                    double ahead = far[1] - along;
                    farCount = farCount > 0 && Math.abs(far[1] - farAlong) < 300 ? farCount + 1 : 1;
                    farAlong = far[1];
                    if (!joined || (ahead >= 0 && ahead <= SKIP_AHEAD_M) || farCount >= OFF_ROUTE_FIXES) rejoin(far[1]);
                } else {
                    farCount = 0;
                }
            }
        }

        Update u = new Update();
        u.offRoute = offCount >= OFF_ROUTE_FIXES || (!joined && offCount > 0);
        int count = at.length;
        int nextIndex = count - 1;
        for (int i = 0; i < count; i++) {
            if (at[i] > along + 1) {
                nextIndex = i;
                break;
            }
        }
        for (int i = 1; i < count - 1; i++) {
            if (at[i] > before + 1 && at[i] <= along + 1) {
                turns++;
                if (late.contains(i)) announced++;
            }
        }
        u.along = along;
        u.nextIndex = nextIndex;
        u.next = maneuvers.get(nextIndex);
        u.distanceToNext = Math.max(0, at[nextIndex] - along);
        u.remaining = Math.max(0, total - along);
        boolean last = nextIndex == count - 1;
        u.now = !u.offRoute && u.distanceToNext <= lateAlertM(v);

        if (!opened) {
            opened = true;
            u.cue = "start";
            if (u.offRoute) u.speak = opening + " Head for the start of the route.";
            else if (u.now && !last) u.speak = opening + " " + sayTurn(nextIndex, v);
            else if (along < 50) u.speak = opening + " " + maneuvers.get(0).pre;
            else {
                u.speak = opening + " " + describe(nextIndex, u.distanceToNext, u.now, v);
                if (u.distanceToNext <= earlyAlertM(v)) early.add(nextIndex);
            }
        } else if (u.offRoute) {
            if (!wasOff && joined) {
                u.cue = "off";
                u.speak = "You are off the route.";
            }
        } else if (last && u.remaining < 40) {
            if (!arrived) {
                arrived = true;
                u.cue = "arrive";
                u.speak = "You have arrived. Enjoy!";
            }
        } else if (u.now && !last && !late.contains(nextIndex)) {
            u.cue = "turn";
            u.speak = sayTurn(nextIndex, v);
        } else if (wasOff) {
            u.cue = "back";
            u.speak = "Back on the route. " + describe(nextIndex, u.distanceToNext, u.now, v);
            if (u.distanceToNext <= earlyAlertM(v)) early.add(nextIndex);
        } else if (u.distanceToNext <= earlyAlertM(v) && u.distanceToNext > lateAlertM(v) * 2 && !early.contains(nextIndex)) {
            early.add(nextIndex);
            u.cue = "soon";
            u.speak = describe(nextIndex, u.distanceToNext, false, 0);
        }
        wasOff = u.offRoute;
        u.arrived = arrived;
        return u;
    }

    /** Returns { distance from the road, metres along the route }. */
    private double[] match(double pLat, double pLon, double from, double to, double perMetre, double maxPenalty, double heading) {
        double kx = Math.cos(pLat * Math.PI / 180) * M_PER_DEG;
        double cost = Double.POSITIVE_INFINITY;
        double distance = Double.POSITIVE_INFINITY;
        double best = -1;
        for (int i = 0; i < cum.length - 1; i++) {
            if (cum[i + 1] < from) continue;
            if (cum[i] > to) break;
            double ax = (lon[i] - pLon) * kx, ay = (lat[i] - pLat) * M_PER_DEG;
            double dx = (lon[i + 1] - lon[i]) * kx, dy = (lat[i + 1] - lat[i]) * M_PER_DEG;
            double len2 = dx * dx + dy * dy;
            if (!Double.isNaN(heading) && len2 > 0) {
                double road = Math.atan2(dx, dy) * 180 / Math.PI;
                double diff = Math.abs(((road - heading + 540) % 360 + 360) % 360 - 180);
                if (diff > 60) continue;
            }
            double t = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
            double d = Math.hypot(ax + t * dx, ay + t * dy);
            double a = cum[i] + t * (cum[i + 1] - cum[i]);
            double c = d + Math.min(maxPenalty, Math.abs(a - along) * perMetre);
            if (c < cost) {
                cost = c;
                distance = d;
                best = a;
            }
        }
        return new double[] { distance, best };
    }

    private void settle(double metres) {
        along = metres;
        joined = true;
        offCount = 0;
        farCount = 0;
    }

    private void rejoin(double metres) {
        forgetAhead(early, metres);
        forgetAhead(late, metres);
        settle(metres);
    }

    private void forgetAhead(Set<Integer> set, double metres) {
        for (Iterator<Integer> it = set.iterator(); it.hasNext(); ) if (at[it.next()] > metres) it.remove();
    }

    private int groupEnd(int i, double speed) {
        double gap = Math.max(35, speed * 2);
        int j = i;
        while (j + 1 < at.length && at[j + 1] - at[j] <= gap) j++;
        return j;
    }

    private String turnText(int i, double speed) {
        StringBuilder text = new StringBuilder(maneuvers.get(i).pre);
        for (int j = i + 1; j <= groupEnd(i, speed); j++) {
            if (!maneuvers.get(j - 1).pre.contains(" Then ")) text.append(' ').append(maneuvers.get(j).pre);
        }
        return text.toString();
    }

    private String sayTurn(int i, double speed) {
        for (int j = i; j <= groupEnd(i, speed); j++) {
            late.add(j);
            early.add(j);
        }
        return turnText(i, speed);
    }

    /** The coming turn in words, at any distance. Also used to catch the rider up after a phone call. */
    public String describe(int i, double distance, boolean now, double speed) {
        Maneuver m = maneuvers.get(i);
        if (now && !m.isArrival()) return turnText(i, speed);
        String alert = m.alert.isEmpty() ? "" : Character.toLowerCase(m.alert.charAt(0)) + m.alert.substring(1);
        return "In " + spokenDistance(distance, units) + ", " + alert;
    }

    private static String counted(double value, String unit) {
        long tenths = Math.round(value * 10);
        String n = tenths % 10 == 0 ? String.valueOf(tenths / 10) : (tenths / 10) + "." + (tenths % 10);
        return n + " " + unit + (n.equals("1") ? "" : "s");
    }

    public static String spokenDistance(double m, String units) {
        if ("km".equals(units)) return m >= 950 ? counted(m / 1000, "kilometer") : Math.max(50, Math.round(m / 50) * 50) + " meters";
        double mi = m / 1609.344;
        if (mi >= 0.6) return counted(mi, "mile");
        if (mi >= 0.4) return "half a mile";
        if (mi >= 0.2) return "a quarter mile";
        return Math.max(100, Math.round(m * 3.28084 / 100) * 100) + " feet";
    }

    private static double haversine(double la1, double lo1, double la2, double lo2) {
        double dLat = Math.toRadians(la2 - la1), dLon = Math.toRadians(lo2 - lo1);
        double h = Math.pow(Math.sin(dLat / 2), 2)
            + Math.cos(Math.toRadians(la1)) * Math.cos(Math.toRadians(la2)) * Math.pow(Math.sin(dLon / 2), 2);
        return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
    }
}
