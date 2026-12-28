package com.javamomma.zama;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.BatteryManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.AtomicFile;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Runs for as long as a ride does: follows the GPS, decides what to say (Guidance) and says it (Voice), with the phone
 * locked and the app out of sight. Shows the next turn as a notification, which Android requires and is handy on the lock screen.
 */
public class RideService extends Service implements LocationListener {

    static final String TAG = "ZAMA-ride";
    static final String ACTION_END = "com.javamomma.zama.END_RIDE";
    private static final String CHANNEL = "ride";
    private static final int NOTE = 1;
    private static final long LOST_AFTER_MS = 20_000;
    private static final long SAY_LOST_AFTER_MS = 45_000;
    private static final long END_AFTER_ARRIVAL_MS = 120_000;

    /** What the app's screen wants to know, when there is one. */
    interface Listener {
        void onFix(JSONObject fix);
        void onSignal(boolean lost);
        void onStopped(JSONObject log);
    }

    static volatile RideService running;
    static volatile Listener listener;

    private final Handler main = new Handler(Looper.getMainLooper());
    private LocationManager locations;
    private PowerManager.WakeLock wake;
    private Voice voice;
    private Guidance guide;
    private JSONObject ride;
    private Guidance.Update latest;
    private double latestSpeed;
    private JSONObject latestFix;
    private String units = "mi";
    private boolean heldForCall;
    private boolean lost;
    private boolean saidLost;
    private String noteTitle = "";
    private String noteText = "";

    private long startedAt;
    private long lastFixAt;
    private long longestGap;
    private long lastSaved;
    private int batteryStart = -1;
    private double metresBefore;
    private double startAlong;
    private int turnsBefore;
    private int announcedBefore;

    // ---------- the ride on disk, so Android can restart the service and it knows where it was ----------

    private static AtomicFile file(Context c) {
        return new AtomicFile(new File(c.getFilesDir(), "ride.json"));
    }

    static void store(Context c, JSONObject ride) throws IOException {
        AtomicFile f = file(c);
        FileOutputStream out = f.startWrite();
        try {
            out.write(ride.toString().getBytes(StandardCharsets.UTF_8));
            f.finishWrite(out);
        } catch (IOException e) {
            f.failWrite(out);
            throw e;
        }
        saveAlong(c, ride.optDouble("along", 0));
    }

    private static void saveAlong(Context c, double along) {
        c.getSharedPreferences("ride", MODE_PRIVATE).edit().putFloat("along", (float) along).apply();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = this;
        startedAt = SystemClock.elapsedRealtime();
        lastFixAt = startedAt;
        batteryStart = battery(this);
        locations = (LocationManager) getSystemService(LOCATION_SERVICE);
        NotificationManager notes = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "Ride guidance", NotificationManager.IMPORTANCE_DEFAULT);
            // Low importance would be the usual way to keep it quiet, but Android leaves those off the lock screen.
            channel.setSound(null, null);
            channel.enableVibration(false);
            channel.setDescription("Shows the next turn while you ride");
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            notes.createNotificationChannel(channel);
        }
        voice = new Voice(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_END.equals(intent.getAction())) {
            end();
            return START_NOT_STICKY;
        }
        // A null intent means Android stopped the service (memory, a crash) and has now brought it back.
        boolean restarted = intent == null;
        try {
            int type = android.os.Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION : 0;
            noteTitle = "Ride started";
            noteText = "Waiting for GPS";
            ServiceCompat.startForeground(this, NOTE, note(), type);
            ride = new JSONObject(new String(file(this).readFully(), StandardCharsets.UTF_8));
            if (guide != null) {
                metresBefore += Math.max(0, guide.along - startAlong);
                turnsBefore += guide.turns;
                announcedBefore += guide.announced;
            }
            units = ride.optString("units", "mi");
            double along = restarted ? getSharedPreferences("ride", MODE_PRIVATE).getFloat("along", 0) : ride.optDouble("along", 0);
            String opening = restarted ? "Guidance resumed." : ride.optString("opening", "Ride started.");
            guide = Ride.guidance(ride.getJSONObject("route"), units, opening, along);
            startAlong = along;
            latest = null;
            voice.muted = ride.optBoolean("muted");
            follow();
            Log.i(TAG, (restarted ? "restarted" : "started") + ", " + guide.total + " m");
        } catch (JSONException | IOException | RuntimeException e) {
            Log.e(TAG, "could not start", e);
            stopEverything();
            return START_NOT_STICKY;
        }
        return START_STICKY;
    }

    private void follow() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            throw new SecurityException("no location permission");
        }
        if (wake == null) {
            wake = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "zama:ride");
            wake.acquire(12 * 3600 * 1000L);
            locations.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, this, Looper.getMainLooper());
            main.postDelayed(watchdog, 5000);
        }
    }

    // ---------- every second ----------

    @Override
    public void onLocationChanged(Location l) {
        if (guide == null) return;
        long now = SystemClock.elapsedRealtime();
        if (latest != null) longestGap = Math.max(longestGap, now - lastFixAt);
        lastFixAt = now;
        double speed = l.hasSpeed() ? l.getSpeed() : Double.NaN;
        latestSpeed = l.hasSpeed() ? l.getSpeed() : 0;
        latest = guide.update(l.getLatitude(), l.getLongitude(), speed, l.hasBearing() ? l.getBearing() : Double.NaN, l.hasAccuracy() ? l.getAccuracy() : Double.NaN);

        if (lost) {
            lost = false;
            if (listener != null) listener.onSignal(false);
        }
        if (latest.speak != null) {
            prompt(latest.speak, latest.cue);
        } else if (saidLost) {
            prompt("G P S is back. " + guide.describe(latest.nextIndex, latest.distanceToNext, latest.now, latestSpeed), "back");
        } else if (heldForCall && !voice.inCall()) {
            // Something was held back during a call: catch the rider up with where things stand now.
            if (latest.offRoute) prompt("You are off the route.", "off");
            else prompt(guide.describe(latest.nextIndex, latest.distanceToNext, latest.now, latestSpeed), "back");
        }
        saidLost = false;

        show();
        if (now - lastSaved > 10_000) {
            lastSaved = now;
            saveAlong(this, latest.along);
        }
        latestFix = fixJson(l);
        if (listener != null) listener.onFix(latestFix);
        if (latest.arrived && "arrive".equals(latest.cue)) main.postDelayed(this::end, END_AFTER_ARRIVAL_MS);
    }

    private void prompt(String text, String cue) {
        voice.buzz(cue);
        if (voice.inCall()) {
            Log.i(TAG, "held for a call [" + cue + "] " + text);
            heldForCall = true;
            return;
        }
        Log.i(TAG, "say [" + cue + "] " + text);
        heldForCall = false;
        voice.say(text, cue);
    }

    private final Runnable watchdog = new Runnable() {
        @Override
        public void run() {
            long quiet = SystemClock.elapsedRealtime() - lastFixAt;
            if (quiet > LOST_AFTER_MS && !lost) {
                lost = true;
                Log.w(TAG, "GPS signal lost");
                if (listener != null) listener.onSignal(true);
                post("Waiting for GPS", noteText);
            }
            // Riders can't see a locked phone, so tell them why it has gone quiet. Not before the first fix: they are still parked.
            if (quiet > SAY_LOST_AFTER_MS && !saidLost && latest != null && !latest.arrived) {
                saidLost = true;
                prompt("G P S signal lost.", "soon");
            }
            main.postDelayed(this, 5000);
        }
    };

    // Older Android versions call these; the defaults only exist from Android 11.
    @Override
    public void onStatusChanged(String provider, int status, Bundle extras) {}

    @Override
    public void onProviderEnabled(String provider) {}

    @Override
    public void onProviderDisabled(String provider) {}

    // ---------- for the screen ----------

    private JSONObject fixJson(Location l) {
        JSONObject o = new JSONObject();
        try {
            o.put("lat", l.getLatitude());
            o.put("lon", l.getLongitude());
            o.put("speed", l.hasSpeed() ? (Object) (double) l.getSpeed() : JSONObject.NULL);
            o.put("heading", l.hasBearing() ? (Object) (double) l.getBearing() : JSONObject.NULL);
            o.put("accuracy", l.hasAccuracy() ? (Object) (double) l.getAccuracy() : JSONObject.NULL);
            o.put("along", latest.along);
        } catch (JSONException e) {
            Log.w(TAG, "fix", e);
        }
        return o;
    }

    JSONObject lastFix() {
        return latestFix;
    }

    boolean isMuted() {
        return voice.muted;
    }

    void setMuted(boolean muted) {
        voice.muted = muted;
        if (muted) voice.hush();
        try {
            if (ride != null) {
                ride.put("muted", muted);
                double along = guide == null ? 0 : guide.along;
                store(this, ride);
                saveAlong(this, along);
            }
        } catch (JSONException | IOException e) {
            Log.w(TAG, "mute", e);
        }
    }

    private void show() {
        if (latest.arrived) post("You have arrived", ride.optString("name"));
        else if (latest.offRoute) post("Off the route", "Next: " + latest.next.instruction);
        else post(shortDistance(latest.distanceToNext) + " · " + latest.next.instruction, shortDistance(latest.remaining) + " to go");
    }

    private String shortDistance(double m) {
        boolean km = "km".equals(units);
        double big = m / (km ? 1000 : 1609.344);
        if (big >= 0.2) return String.format(Locale.US, big < 10 ? "%.1f %s" : "%.0f %s", big, km ? "km" : "mi");
        return km ? Math.round(m / 10) * 10 + " m" : Math.round(m * 3.28084 / 50) * 50 + " ft";
    }

    private void post(String title, String text) {
        if (title.equals(noteTitle) && text.equals(noteText)) return;
        noteTitle = title;
        noteText = text;
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(NOTE, note());
    }

    private Notification note() {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), flags);
        PendingIntent end = PendingIntent.getService(this, 1, new Intent(this, RideService.class).setAction(ACTION_END), flags);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_ride)
            .setColor(0xffe3a72f)
            .setContentTitle(noteTitle)
            .setContentText(noteText)
            .setContentIntent(open)
            .addAction(0, "End ride", end)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build();
    }

    // ---------- the end ----------

    /** Percent, or -1 when unknown. */
    static int battery(Context c) {
        Intent i = c.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if (i == null) return -1;
        int level = i.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), scale = i.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
        return level < 0 ? -1 : Math.round(level * 100f / scale);
    }

    /** How the ride went: enough to tell whether every turn was spoken and what it cost in battery. */
    JSONObject log() {
        JSONObject o = new JSONObject();
        try {
            o.put("seconds", (SystemClock.elapsedRealtime() - startedAt) / 1000);
            o.put("metres", metresBefore + (guide == null ? 0 : Math.max(0, guide.along - startAlong)));
            o.put("turns", turnsBefore + (guide == null ? 0 : guide.turns));
            o.put("announced", announcedBefore + (guide == null ? 0 : guide.announced));
            o.put("spoken", voice.spoken);
            o.put("longestGapS", longestGap / 1000);
            o.put("batteryStart", batteryStart < 0 ? JSONObject.NULL : batteryStart);
            int end = battery(this);
            o.put("batteryEnd", end < 0 ? JSONObject.NULL : end);
        } catch (JSONException e) {
            Log.w(TAG, "log", e);
        }
        return o;
    }

    void end() {
        JSONObject log = log();
        Log.i(TAG, "ended " + log);
        Listener l = listener;
        stopEverything();
        if (l != null) l.onStopped(log);
    }

    private void stopEverything() {
        file(this).delete();
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
        release();
    }

    private void release() {
        main.removeCallbacksAndMessages(null);
        locations.removeUpdates(this);
        if (wake != null && wake.isHeld()) wake.release();
        wake = null;
        voice.close();
        guide = null;
        running = null;
    }

    @Override
    public void onDestroy() {
        if (running == this) release();
        super.onDestroy();
    }
}
