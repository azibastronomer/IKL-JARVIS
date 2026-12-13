package com.ikltechnologies.jarvisclient;

import android.app.KeyguardManager;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.speech.tts.TextToSpeech;
import android.util.Base64;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.appcompat.app.AppCompatActivity;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

public class IncomingCallActivity extends AppCompatActivity {

    public static final String EXTRA_RELAY_URL = "extra_relay_url";
    public static final String EXTRA_CALL_ID = "extra_call_id";
    public static final String EXTRA_CALLER = "extra_caller";
    public static final String EXTRA_REASON = "extra_reason";
    public static final int NOTIFICATION_ID_INCOMING_CALL = 9001;

    private final ExecutorService ioPool = Executors.newCachedThreadPool();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private Ringtone ringtone;
    private Vibrator vibrator;
    private PowerManager.WakeLock wakeLock;
    private TextToSpeech tts;

    private String relayBaseUrl;
    private String callId;
    private volatile boolean callActive = false;
    private volatile boolean disposed = false;
    private int lastAudioSeq = 0;
    private TextView statusLabel;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        wakeScreenAndShowOverLock();

        Intent intent = getIntent();
        String rawRelay = intent != null ? intent.getStringExtra(EXTRA_RELAY_URL) : null;
        relayBaseUrl = normalizeBaseUrl(rawRelay);
        callId = intent != null && intent.getStringExtra(EXTRA_CALL_ID) != null
                ? intent.getStringExtra(EXTRA_CALL_ID) : "live-call";
        String caller = intent != null && intent.getStringExtra(EXTRA_CALLER) != null
                ? intent.getStringExtra(EXTRA_CALLER) : "JARVIS";
        String reason = intent != null && intent.getStringExtra(EXTRA_REASON) != null
                ? intent.getStringExtra(EXTRA_REASON) : "LAPTOP LINK • INCOMING CALL";

        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(NOTIFICATION_ID_INCOMING_CALL);

        tts = new TextToSpeech(this, status -> {
            if (status == TextToSpeech.SUCCESS) {
                tts.setLanguage(Locale.US);
            }
        });

        setContentView(buildUi(caller, reason));
        startRingingAndVibration();
    }

    private String normalizeBaseUrl(String raw) {
        if (raw == null || raw.trim().isEmpty()) {
            return "https://topics-muze-strikes-bass.trycloudflare.com";
        }
        String clean = raw.trim();
        if (clean.endsWith("/api/updates")) {
            clean = clean.substring(0, clean.length() - "/api/updates".length());
        }
        while (clean.endsWith("/")) {
            clean = clean.substring(0, clean.length() - 1);
        }
        return clean;
    }

    private void wakeScreenAndShowOverLock() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
            KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null) km.requestDismissKeyguard(this, null);
        }
        getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                        | WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                        | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
        );

        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null && wakeLock == null) {
            wakeLock = pm.newWakeLock(
                    PowerManager.FULL_WAKE_LOCK
                            | PowerManager.ACQUIRE_CAUSES_WAKEUP
                            | PowerManager.ON_AFTER_RELEASE,
                    "IKLJarvis:CallWakeLock"
            );
            wakeLock.acquire(120_000L);
        }
    }

    private void startRingingAndVibration() {
        try {
            Uri uri = RingtoneManager.getActualDefaultRingtoneUri(this, RingtoneManager.TYPE_RINGTONE);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            ringtone = RingtoneManager.getRingtone(this, uri);
            if (ringtone != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    ringtone.setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build());
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    ringtone.setLooping(true);
                }
                ringtone.play();
            }
        } catch (Exception ignored) {
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                vibrator = vm != null ? vm.getDefaultVibrator() : null;
            } else {
                vibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (vibrator != null && vibrator.hasVibrator()) {
                long[] pattern = new long[]{0, 600, 400, 600, 800};
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
                } else {
                    vibrator.vibrate(pattern, 0);
                }
            }
        } catch (Exception ignored) {
        }
    }

    private void stopRingingAndVibration() {
        try {
            if (ringtone != null && ringtone.isPlaying()) ringtone.stop();
        } catch (Exception ignored) {
        }
        try {
            if (vibrator != null) vibrator.cancel();
        } catch (Exception ignored) {
        }
    }

    private void onSwipeAnswered() {
        stopRingingAndVibration();
        callActive = true;
        if (statusLabel != null) statusLabel.setText("CONNECTED • LIVE VOICE ACTIVE");

        ioPool.execute(() -> {
            postJson(relayBaseUrl + "/api/call/answer", "{\"call_id\":\"" + callId + "\"}");
            startIncomingAudioPollLoop();
        });
    }

    private void onSwipeDeclined() {
        stopRingingAndVibration();
        callActive = false;
        disposed = true;
        ioPool.execute(() -> postJson(relayBaseUrl + "/api/call/hangup", "{\"call_id\":\"" + callId + "\"}"));
        finish();
    }

    private void startIncomingAudioPollLoop() {
        while (callActive && !disposed) {
            try {
                String url = relayBaseUrl + "/api/call/status?dir=to-phone&since=" + lastAudioSeq;
                HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(6000);

                if (conn.getResponseCode() == 200) {
                    String resp = readAll(conn.getInputStream());
                    JSONObject obj = new JSONObject(resp);
                    String st = obj.optString("status", "active");
                    if ("ended".equals(st) || "idle".equals(st)) {
                        callActive = false;
                        mainHandler.post(this::finish);
                        break;
                    }
                    JSONArray arr = obj.optJSONArray("audio");
                    if (arr != null) {
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject item = arr.getJSONObject(i);
                            lastAudioSeq = Math.max(lastAudioSeq, item.optInt("seq", lastAudioSeq));
                            String b64 = item.optString("b64", "");
                            String mime = item.optString("mime", "audio/webm");
                            String text = item.optString("text", "");
                            if (!b64.isEmpty()) {
                                playBase64Audio(b64, mime);
                            }
                            if (!text.isEmpty() && tts != null) {
                                tts.speak(text, TextToSpeech.QUEUE_ADD, null, "call_" + lastAudioSeq);
                            }
                        }
                    }
                }
                conn.disconnect();
                Thread.sleep(500);
            } catch (Exception ignored) {
                try {
                    Thread.sleep(900);
                } catch (InterruptedException ie) {
                    break;
                }
            }
        }
    }

    public void sendVoiceClipToLaptop(byte[] audioBytes, String mime, String spokenText) {
        String b64 = audioBytes != null && audioBytes.length > 0
                ? Base64.encodeToString(audioBytes, Base64.NO_WRAP)
                : "";
        ioPool.execute(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("mime", mime);
                body.put("b64", b64);
                if (spokenText != null && !spokenText.isEmpty()) {
                    body.put("text", spokenText);
                }
                postJson(relayBaseUrl + "/api/call/audio/from-phone", body.toString());
            } catch (Exception ignored) {
            }
        });
    }

    private void playBase64Audio(String b64, String mime) {
        try {
            byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
            String ext = mime.contains("wav") ? ".wav" : mime.contains("mp4") || mime.contains("m4a") ? ".m4a" : ".webm";
            File temp = File.createTempFile("jarvis_rx_", ext, getCacheDir());
            try (FileOutputStream fos = new FileOutputStream(temp)) {
                fos.write(bytes);
            }
            MediaPlayer mp = new MediaPlayer();
            mp.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build());
            mp.setDataSource(temp.getAbsolutePath());
            mp.setOnCompletionListener(player -> {
                player.release();
                //noinspection ResultOfMethodCallIgnored
                temp.delete();
            });
            mp.prepare();
            mp.start();
        } catch (Exception ignored) {
        }
    }

    private void postJson(String targetUrl, String jsonBody) {
        try {
            HttpURLConnection conn = (HttpURLConnection) new URL(targetUrl).openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(6000);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            try (OutputStream os = conn.getOutputStream()) {
                os.write(jsonBody.getBytes("UTF-8"));
            }
            conn.getResponseCode();
            conn.disconnect();
        } catch (Exception ignored) {
        }
    }

    private String readAll(InputStream is) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[2048];
        int n;
        while ((n = is.read(buf)) != -1) baos.write(buf, 0, n);
        return baos.toString("UTF-8");
    }

    private View buildSwipeTrack(
            String labelText,
            String thumbGlyph,
            int trackBgColor,
            int trackBorderColor,
            int thumbBgColor,
            int thumbTextColor,
            Runnable onComplete
    ) {
        float density = getResources().getDisplayMetrics().density;
        int trackHeight = (int) (66 * density);
        int thumbSize = (int) (54 * density);
        int pad = (trackHeight - thumbSize) / 2;

        FrameLayout track = new FrameLayout(this);
        GradientDrawable trackBg = new GradientDrawable();
        trackBg.setColor(trackBgColor);
        trackBg.setCornerRadius(trackHeight / 2f);
        trackBg.setStroke((int) (2 * density), trackBorderColor);
        track.setBackground(trackBg);

        TextView hint = new TextView(this);
        hint.setText(labelText);
        hint.setTextColor(Color.parseColor("#D4D4D8"));
        hint.setTextSize(13f);
        hint.setLetterSpacing(0.14f);
        hint.setGravity(Gravity.CENTER);
        track.addView(hint, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        TextView thumb = new TextView(this);
        thumb.setText(thumbGlyph);
        thumb.setTextColor(thumbTextColor);
        thumb.setTextSize(20f);
        thumb.setGravity(Gravity.CENTER);
        GradientDrawable thumbBg = new GradientDrawable();
        thumbBg.setShape(GradientDrawable.OVAL);
        thumbBg.setColor(thumbBgColor);
        thumb.setBackground(thumbBg);

        FrameLayout.LayoutParams thumbParams = new FrameLayout.LayoutParams(thumbSize, thumbSize);
        thumbParams.gravity = Gravity.START | Gravity.CENTER_VERTICAL;
        thumbParams.leftMargin = pad;
        track.addView(thumb, thumbParams);

        thumb.setOnTouchListener(new View.OnTouchListener() {
            private float downX = 0f;
            private boolean triggered = false;

            @Override
            public boolean onTouch(View v, MotionEvent event) {
                if (triggered) return true;
                int maxSlide = track.getWidth() - v.getWidth() - (pad * 2);
                if (maxSlide <= 0) return false;

                int action = event.getActionMasked();
                if (action == MotionEvent.ACTION_DOWN) {
                    downX = event.getRawX() - v.getTranslationX();
                    v.getParent().requestDisallowInterceptTouchEvent(true);
                    return true;
                } else if (action == MotionEvent.ACTION_MOVE) {
                    float dx = Math.max(0f, Math.min(event.getRawX() - downX, maxSlide));
                    v.setTranslationX(dx);
                    hint.setAlpha(Math.max(0f, 1f - (dx / (maxSlide * 0.75f))));
                    return true;
                } else if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                    if (v.getTranslationX() >= maxSlide * 0.80f) {
                        triggered = true;
                        v.setTranslationX(maxSlide);
                        hint.setAlpha(0f);
                        onComplete.run();
                    } else {
                        v.animate().translationX(0f).setDuration(180).start();
                        hint.animate().alpha(1f).setDuration(180).start();
                    }
                    return true;
                }
                return false;
            }
        });

        return track;
    }

    private View buildUi(String caller, String reason) {
        float density = getResources().getDisplayMetrics().density;
        int pad = (int) (20 * density);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#09090B"));
        root.setPadding(pad, pad * 2, pad, pad * 2);

        TextView topBar = new TextView(this);
        topBar.setText("INCOMING CALL   •   IKL JARVIS LINK");
        topBar.setTextColor(Color.parseColor("#A1A1AA"));
        topBar.setTextSize(12f);
        topBar.setLetterSpacing(0.12f);
        root.addView(topBar);

        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setGravity(Gravity.CENTER_HORIZONTAL);
        card.setPadding(pad, pad, pad, pad);
        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setColor(Color.parseColor("#18181B"));
        cardBg.setCornerRadius(28f * density);
        cardBg.setStroke((int) (2 * density), Color.parseColor("#27272A"));
        card.setBackground(cardBg);

        LinearLayout.LayoutParams cardParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f);
        cardParams.topMargin = pad;
        cardParams.bottomMargin = pad;
        root.addView(card, cardParams);

        statusLabel = new TextView(this);
        statusLabel.setText("INCOMING LINK FROM LAPTOP");
        statusLabel.setTextColor(Color.parseColor("#FCA5A5"));
        statusLabel.setTextSize(11f);
        statusLabel.setPadding(pad, 12, pad, 12);
        GradientDrawable badgeBg = new GradientDrawable();
        badgeBg.setColor(Color.parseColor("#450A0A"));
        badgeBg.setCornerRadius(999f);
        badgeBg.setStroke((int) (2 * density), Color.parseColor("#991B1B"));
        statusLabel.setBackground(badgeBg);
        card.addView(statusLabel);

        TextView avatar = new TextView(this);
        int avatarSize = (int) (88 * density);
        avatar.setText(caller.length() >= 2 ? caller.substring(0, 2).toUpperCase() : "JV");
        avatar.setTextColor(Color.WHITE);
        avatar.setTextSize(26f);
        avatar.setGravity(Gravity.CENTER);
        GradientDrawable avatarBg = new GradientDrawable();
        avatarBg.setShape(GradientDrawable.OVAL);
        avatarBg.setColor(Color.parseColor("#27272A"));
        avatarBg.setStroke((int) (4 * density), Color.parseColor("#DC2626"));
        avatar.setBackground(avatarBg);
        LinearLayout.LayoutParams avParams = new LinearLayout.LayoutParams(avatarSize, avatarSize);
        avParams.topMargin = pad;
        card.addView(avatar, avParams);

        TextView callerTv = new TextView(this);
        callerTv.setText(caller);
        callerTv.setTextColor(Color.WHITE);
        callerTv.setTextSize(28f);
        callerTv.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams callerParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        callerParams.topMargin = 16;
        card.addView(callerTv, callerParams);

        TextView reasonTv = new TextView(this);
        reasonTv.setText(reason);
        reasonTv.setTextColor(Color.parseColor("#F87171"));
        reasonTv.setTextSize(13f);
        reasonTv.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams reasonParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        reasonParams.topMargin = 8;
        card.addView(reasonTv, reasonParams);

        View answerTrack = buildSwipeTrack(
                "SLIDE TO ANSWER",
                ">",
                Color.parseColor("#141417"),
                Color.parseColor("#27272A"),
                Color.parseColor("#A7F3D0"),
                Color.parseColor("#06281E"),
                this::onSwipeAnswered
        );
        root.addView(answerTrack, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        View declineTrack = buildSwipeTrack(
                "SLIDE TO DECLINE",
                "✕",
                Color.parseColor("#2A0A0E"),
                Color.parseColor("#7F1D1D"),
                Color.parseColor("#F87171"),
                Color.parseColor("#2A0A0E"),
                this::onSwipeDeclined
        );
        LinearLayout.LayoutParams decParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        decParams.topMargin = (int) (14 * density);
        root.addView(declineTrack, decParams);

        return root;
    }

    @Override
    protected void onDestroy() {
        disposed = true;
        callActive = false;
        stopRingingAndVibration();
        ioPool.shutdownNow();
        if (tts != null) {
            tts.stop();
            tts.shutdown();
        }
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }
}