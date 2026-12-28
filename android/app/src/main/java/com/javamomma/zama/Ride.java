package com.javamomma.zama;

import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Reads the route the web side sends (nativeRoute in js/ride.js). */
final class Ride {
    private Ride() {}

    static Guidance guidance(JSONObject route, String units, String opening, double along) throws JSONException {
        JSONArray c = route.getJSONArray("coords"), list = route.getJSONArray("maneuvers");
        if (c.length() < 4 || list.length() == 0) throw new JSONException("The route is empty");
        double[] coords = new double[c.length()];
        for (int i = 0; i < coords.length; i++) coords[i] = c.getDouble(i);
        List<Guidance.Maneuver> maneuvers = new ArrayList<>();
        for (int i = 0; i < list.length(); i++) {
            JSONObject m = list.getJSONObject(i);
            maneuvers.add(new Guidance.Maneuver(m.optInt("type"), m.optInt("idx"), m.optString("instruction"), m.optString("alert"), m.optString("pre")));
        }
        return new Guidance(coords, maneuvers, units, opening, along);
    }
}
