package com.javamomma.zama;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.nio.file.Files;
import java.nio.file.Paths;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

/** Replays the drives recorded by scripts/guidance-vectors.mjs: this copy must do exactly what the website's does. */
public class GuidanceTest {

    @Test
    public void sameAsTheWebsite() throws Exception {
        String file = System.getenv("GUIDANCE_VECTORS");
        assertTrue("Set GUIDANCE_VECTORS to the file made by: node scripts/guidance-vectors.mjs <file>", file != null);
        JSONArray cases = new JSONArray(new String(Files.readAllBytes(Paths.get(file)), "UTF-8"));
        assertTrue(cases.length() > 0);
        for (int c = 0; c < cases.length(); c++) {
            JSONObject drive = cases.getJSONObject(c);
            Guidance g = Ride.guidance(drive.getJSONObject("route"), drive.getString("units"), "Ride started.", 0);
            JSONArray fixes = drive.getJSONArray("fixes"), expected = drive.getJSONArray("expected");
            for (int i = 0; i < fixes.length(); i++) {
                JSONArray f = fixes.getJSONArray(i), e = expected.getJSONArray(i);
                Guidance.Update u = g.update(f.getDouble(0), f.getDouble(1), f.optDouble(2), f.optDouble(3), f.optDouble(4));
                String where = drive.getString("name") + ", fix " + i;
                assertEquals(where, e.getDouble(0), u.along, 0.05);
                assertEquals(where, e.getInt(1), u.nextIndex);
                assertEquals(where, e.getInt(2) == 1, u.offRoute);
                assertEquals(where, e.getInt(3) == 1, u.now);
                assertEquals(where, e.getInt(4) == 1, u.arrived);
                assertEquals(where, e.getString(5), u.cue == null ? "" : u.cue);
                assertEquals(where, e.getString(6), u.speak == null ? "" : u.speak);
                assertEquals(where, e.getInt(7), g.turns);
                assertEquals(where, e.getInt(8), g.announced);
            }
        }
    }
}
