package com.javamomma.zama;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Log;
import java.util.Locale;

/** Chime, spoken words and vibration. Music is turned down while it speaks; a phone call is never talked over. */
class Voice {
    private final Context context;
    private final AudioManager audio;
    private final Vibrator vibrator;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final AudioAttributes attributes = new AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build();
    private AudioFocusRequest focus;
    private TextToSpeech tts;
    private boolean ready;
    private boolean closed;
    private int serial;
    private String waitingText;
    private String waitingCue;
    boolean muted;
    /** Prompts heard to the end. */
    int spoken;

    Voice(Context context) {
        this.context = context;
        audio = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        vibrator = (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(attributes).build();
        }
        connect();
    }

    private void connect() {
        ready = false;
        tts = new TextToSpeech(context, status -> main.post(() -> {
            if (closed) return;
            if (status != TextToSpeech.SUCCESS) {
                Log.w(RideService.TAG, "voice unavailable");
                return;
            }
            // Directions come in English.
            if (tts.setLanguage(Locale.US) < TextToSpeech.LANG_AVAILABLE) tts.setLanguage(Locale.ENGLISH);
            tts.setAudioAttributes(attributes);
            tts.addEarcon("[turn]", context.getPackageName(), R.raw.turn);
            tts.addEarcon("[off]", context.getPackageName(), R.raw.off);
            tts.setOnUtteranceProgressListener(new Progress());
            ready = true;
            Log.i(RideService.TAG, "voice ready");
            if (waitingText != null) say(waitingText, waitingCue);
        }));
    }

    boolean available() {
        return ready;
    }

    boolean inCall() {
        int mode = audio.getMode();
        return mode == AudioManager.MODE_IN_CALL || mode == AudioManager.MODE_IN_COMMUNICATION || mode == AudioManager.MODE_RINGTONE;
    }

    void buzz(String cue) {
        long[] pattern;
        if ("turn".equals(cue)) pattern = new long[] { 0, 180, 90, 180 };
        else if ("off".equals(cue)) pattern = new long[] { 0, 700 };
        else return;
        if (vibrator == null || !vibrator.hasVibrator()) return;
        AudioAttributes notice = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) vibrator.vibrate(VibrationEffect.createWaveform(pattern, -1), notice);
        else vibrator.vibrate(pattern, -1, notice);
    }

    void say(String text, String cue) {
        if (muted || closed) return;
        if (!ready) {
            // Speech is still starting up: keep the newest prompt for when it is.
            waitingText = text;
            waitingCue = cue;
            return;
        }
        waitingText = null;
        if (focus != null) audio.requestAudioFocus(focus);
        else audio.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK);
        // An early warning waits its turn; anything else is about right now and cuts in.
        int queue = "soon".equals(cue) ? TextToSpeech.QUEUE_ADD : TextToSpeech.QUEUE_FLUSH;
        String id = "zama-" + (++serial);
        int result = TextToSpeech.SUCCESS;
        if (!"soon".equals(cue)) {
            tts.playEarcon("off".equals(cue) ? "[off]" : "[turn]", queue, null, id + "-chime");
            result = tts.speak(text, TextToSpeech.QUEUE_ADD, null, id);
        } else {
            result = tts.speak(text, queue, null, id);
        }
        if (result != TextToSpeech.SUCCESS) {
            // The speech service was shut down by the system: start it again and say this first.
            Log.w(RideService.TAG, "voice lost, reconnecting");
            tts.shutdown();
            waitingText = text;
            waitingCue = cue;
            connect();
        }
    }

    void hush() {
        waitingText = null;
        if (ready) tts.stop();
        letGo();
    }

    private void letGo() {
        if (focus != null) audio.abandonAudioFocusRequest(focus);
        else audio.abandonAudioFocus(null);
    }

    /** Lets the last words finish, then shuts down. */
    void close() {
        muted = true;
        main.postDelayed(() -> {
            closed = true;
            letGo();
            tts.shutdown();
        }, 300);
    }

    private class Progress extends UtteranceProgressListener {
        @Override
        public void onStart(String id) {}

        @Override
        public void onDone(String id) {
            if (id.endsWith("-chime")) return;
            main.post(() -> {
                spoken++;
                Log.i(RideService.TAG, "heard " + id);
                if (id.equals("zama-" + serial)) letGo();
            });
        }

        @Override
        public void onError(String id) {
            Log.w(RideService.TAG, "could not play " + id);
            if (!id.endsWith("-chime")) main.post(() -> letGo());
        }
    }
}
