package com.javamomma.zama;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.location.LocationManager;
import android.os.Build;
import android.os.PowerManager;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.IOException;
import org.json.JSONException;
import org.json.JSONObject;

/** The bridge between the page (js/ride.js) and RideService. */
@CapacitorPlugin(
    name = "Ride",
    permissions = {
        @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }),
        @Permission(alias = "notifications", strings = { "android.permission.POST_NOTIFICATIONS" })
    }
)
public class RidePlugin extends Plugin implements RideService.Listener {

    @Override
    public void load() {
        RideService.listener = this;
    }

    @Override
    protected void handleOnDestroy() {
        if (RideService.listener == this) RideService.listener = null;
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) requestPermissionForAlias("location", call, "afterLocation");
        else askToNotify(call);
    }

    @PermissionCallback
    private void afterLocation(PluginCall call) {
        // Approximate location is not enough to tell one road from the next.
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            call.reject("ZAMA needs your precise location to guide you. Allow it in the phone's settings, under Apps, ZAMA, Permissions.");
        } else {
            askToNotify(call);
        }
    }

    /** The next turn on the lock screen. Guidance works without it, so a no is fine. */
    private void askToNotify(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") == PermissionState.PROMPT) requestPermissionForAlias("notifications", call, "begin");
        else begin(call);
    }

    @PermissionCallback
    private void begin(PluginCall call) {
        LocationManager lm = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
        if (!lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
            call.reject("Location is turned off on this phone. Turn it on and tap Ride again.");
            return;
        }
        try {
            JSObject route = call.getObject("route");
            if (route == null) throw new JSONException("no route");
            RideService.store(getContext(), call.getData());
            RideService.listener = this;
            ContextCompat.startForegroundService(getContext(), new Intent(getContext(), RideService.class));
        } catch (IOException | JSONException | RuntimeException e) {
            call.reject("Guidance could not start: " + e.getMessage());
            return;
        }
        JSArray warnings = new JSArray();
        PowerManager power = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        if (power.isPowerSaveMode()) {
            boolean gpsStops = Build.VERSION.SDK_INT >= 28 &&
                (power.getLocationPowerSaveMode() == PowerManager.LOCATION_MODE_ALL_DISABLED_WHEN_SCREEN_OFF ||
                    power.getLocationPowerSaveMode() == PowerManager.LOCATION_MODE_GPS_DISABLED_WHEN_SCREEN_OFF);
            warnings.put(gpsStops ? "Battery saver is on and stops GPS when the screen is off. Turn it off, or keep the screen on." : "Battery saver is on. If directions stop, turn it off.");
        }
        call.resolve(new JSObject().put("warnings", warnings));
    }

    /** Which build this is, so the page can tell when a newer one is out (js/update.js). */
    @PluginMethod
    public void version(PluginCall call) {
        try {
            call.resolve(new JSObject().put("version", getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName));
        } catch (android.content.pm.PackageManager.NameNotFoundException e) {
            call.reject("unknown version");
        }
    }

    @PluginMethod
    public void setMuted(PluginCall call) {
        RideService s = RideService.running;
        if (s != null) s.setMuted(Boolean.TRUE.equals(call.getBoolean("muted", false)));
        call.resolve();
    }

    /** Is a ride going on? The page asks when it (re)loads. */
    @PluginMethod
    public void status(PluginCall call) {
        RideService s = RideService.running;
        JSObject o = new JSObject().put("active", s != null);
        if (s != null) o.put("muted", s.isMuted());
        if (s != null && s.lastFix() != null) o.put("fix", s.lastFix());
        call.resolve(o);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        RideService s = RideService.running;
        if (s == null) {
            call.resolve();
            return;
        }
        getActivity().runOnUiThread(() -> {
            JSONObject log = s.log();
            s.end();
            call.resolve(copy(log));
        });
    }

    @Override
    public void onFix(JSONObject fix) {
        notifyListeners("fix", copy(fix));
    }

    @Override
    public void onSignal(boolean lost) {
        notifyListeners("signal", new JSObject().put("lost", lost));
    }

    @Override
    public void onStopped(JSONObject log) {
        notifyListeners("stopped", copy(log));
    }

    private static JSObject copy(JSONObject o) {
        try {
            return JSObject.fromJSONObject(o);
        } catch (JSONException e) {
            return new JSObject();
        }
    }
}
