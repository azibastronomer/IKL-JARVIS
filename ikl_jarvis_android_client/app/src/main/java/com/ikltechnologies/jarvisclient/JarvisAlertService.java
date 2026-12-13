package com.ikltechnologies.jarvisclient;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.speech.tts.TextToSpeech;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class JarvisAlertService extends Service implements TextToSpeech.OnInitListener {

    public static final String PREFS_NAME = "ikl_jarvis_remote_prefs";
    public static final String KEY_RELAY_URL = "relay_url";
    public static final String KEY_AUTO_SPEAK = "auto_speak";
    public static final String KEY_LAST_EVENT_ID = "last_event_id";
    public static final String KEY_LAST_CALLED_ID = "last_called_id";
    public static final String ACTION_START = "com.ikltechnologies.jarvisclient.START";
    public static final String ACTION_STOP = "com.ikltechnologies.jarvisclient.STOP";
    public static final String ACTION_NEW_UPDATE = "com.ikltechnologies.jarvisclient.NEW_UPDATE";
    public static final String EXTRA_UPDATE_LINE = "update_line";
    public static final String EXTRA_SPEAK_NOW = "speak_now";

    private static final String CHANNEL_ID = "ikl_jarvis_alerts_channel";
    private static final int FOREGROUND_ID = 1987;
    private static final long POLL_INTERVAL_MS = 5000L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService networkExecutor = Executors.newSingleThreadExecutor();
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private boolean running = false;
    private String pendingSpeech = null;
    private String lastLaunchedCallId = "";

    private final Runnable pollRunnable = new Runnable() {
        @Override
        public void run() {
            if (!running) return;
            pollRelayOnce();
            mainHandler.postDelayed(this, POLL_INTERVAL_MS);
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        tts = new TextToSpeech(this, this);
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(action)) {
            running = false;
            mainHandler.removeCallbacks(pollRunnable);
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }

        startForeground(FOREGROUND_ID, buildPersistentNotification("Monitoring home updates over network..."));
        if (!running) {
            running = true;
            mainHandler.removeCallbacks(pollRunnable);
            mainHandler.post(pollRunnable);
        }

        if (intent != null && intent.hasExtra(EXTRA_SPEAK_NOW)) {
            String speechText = intent.getStringExtra(EXTRA_SPEAK_NOW);
            if (speechText != null && !speechText.trim().isEmpty()) {
                speakOutLoud(speechText);
            }
        }
        return START_STICKY;
    }

    private void pollRelayOnce() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String relayUrl = prefs.getString(KEY_RELAY_URL, "").trim();
        if (relayUrl.isEmpty()) {
            return;
        }

        String baseUrl = relayUrl;
        if (baseUrl.endsWith("/api/updates")) {
            baseUrl = baseUrl.substring(0, baseUrl.length() - "/api/updates".length());
        }
        while (baseUrl.endsWith("/")) {
            baseUrl = baseUrl.substring(0, baseUrl.length() - 1);
        }
        String updatesUrl = baseUrl + "/api/updates";
        String lastId = prefs.getString(KEY_LAST_EVENT_ID, "");
        String sep = updatesUrl.contains("?") ? "&" : "?";
        final String targetUrl = lastId.isEmpty()
                ? updatesUrl
                : updatesUrl + sep + "since=" + android.net.Uri.encode(lastId);

        networkExecutor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(targetUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(7000);
                conn.setRequestProperty("Accept", "application/json");
                conn.setRequestProperty("X-IKL-Client", "IKL-JARVIS-Android");

                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) return;

                BufferedReader reader = new BufferedReader(
                        new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8)
                );
                StringBuilder sb = new StringBuilder();
                String line;
                while ((line = reader.readLine()) != null) {
                    sb.append(line);
                }
                reader.close();

                handlePayload(sb.toString());
            } catch (Exception ignored) {
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private void handlePayload(String rawJson) {
        if (rawJson == null || rawJson.trim().isEmpty()) return;
        try {
            JSONObject root = new JSONObject(rawJson);

            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            boolean autoSpeak = prefs.getBoolean(KEY_AUTO_SPEAK, true);
            String latestId = prefs.getString(KEY_LAST_EVENT_ID, "");
            if (lastLaunchedCallId == null || lastLaunchedCallId.isEmpty()) {
                lastLaunchedCallId = prefs.getString(KEY_LAST_CALLED_ID, "");
            }

            JSONObject callObj = root.optJSONObject("call");
            if (callObj != null) {
                String callStatus = callObj.optString("status", "");
                String callId = callObj.optString("call_id", "");
                String caller = callObj.optString("caller", "JARVIS");
                String reason = callObj.optString("reason", "Incoming live link from laptop");
                String callTriggerKey = callId + ":" + callStatus.toLowerCase(Locale.US);
                if ("ringing".equalsIgnoreCase(callStatus)
                        && !callId.isEmpty()
                        && !callTriggerKey.equals(lastLaunchedCallId)) {
                    lastLaunchedCallId = callTriggerKey;
                    prefs.edit().putString(KEY_LAST_CALLED_ID, callTriggerKey).apply();
                    mainHandler.post(() -> launchIncomingCallScreen(callId, caller, reason));
                } else if ("idle".equalsIgnoreCase(callStatus) || "ended".equalsIgnoreCase(callStatus)) {
                    lastLaunchedCallId = "";
                    prefs.edit().remove(KEY_LAST_CALLED_ID).apply();
                }
            }

            JSONArray updates = root.optJSONArray("updates");
            if (updates == null) {
                if (root.has("message") || root.has("title") || root.has("type")) {
                    updates = new JSONArray().put(root);
                } else {
                    return;
                }
            }

            for (int i = 0; i < updates.length(); i++) {
                JSONObject item = updates.optJSONObject(i);
                if (item == null) continue;

                String id = item.optString("id", String.valueOf(System.currentTimeMillis() + i));
                String type = item.optString("type", "");
                boolean jarvisCalling = "incoming_call".equalsIgnoreCase(type) || item.optBoolean("call", false);
                String title = item.optString("title", jarvisCalling ? "JARVIS Incoming Call" : "Home Attention Alert");
                String message = item.optString("message", jarvisCalling
                        ? "JARVIS is calling you on the live link."
                        : "Something at home needs your attention, Boss.");
                String spoken = item.optString("speak", title + ". " + message);
                boolean urgent = item.optBoolean("urgent", true);

                latestId = id;
                if (jarvisCalling && !id.equals(lastLaunchedCallId)) {
                    String caller = item.optString("caller", "JARVIS");
                    String reason = item.optString("reason", message);
                    lastLaunchedCallId = id;
                    prefs.edit().putString(KEY_LAST_CALLED_ID, id).apply();
                    mainHandler.post(() -> launchIncomingCallScreen(id, caller, reason));
                } else {
                    postAlertNotification(id.hashCode(), title, message, urgent);
                }
                if (autoSpeak) {
                    speakOutLoud(spoken);
                }
                broadcastLine("[" + title + "] " + message);
            }

            if (!latestId.isEmpty()) {
                prefs.edit().putString(KEY_LAST_EVENT_ID, latestId).apply();
            }
        } catch (Exception ignored) {}
    }

    public void speakOutLoud(String text) {
        if (text == null || text.trim().isEmpty()) return;
        mainHandler.post(() -> {
            if (ttsReady && tts != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    tts.speak(text, TextToSpeech.QUEUE_ADD, null, "jarvis_" + System.currentTimeMillis());
                } else {
                    tts.speak(text, TextToSpeech.QUEUE_ADD, null);
                }
            } else {
                pendingSpeech = text;
            }
        });
    }

    private void postAlertNotification(int notifId, String title, String message, boolean urgent) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(
                this,
                notifId,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_jarvis_core)
                .setContentTitle("IKL JARVIS: " + title)
                .setContentText(message)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(message))
                .setPriority(urgent ? NotificationCompat.PRIORITY_HIGH : NotificationCompat.PRIORITY_DEFAULT)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setAutoCancel(true)
                .setContentIntent(pi);

        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(notifId, builder.build());
        }

        if (urgent) {
            Vibrator vib = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            if (vib != null && vib.hasVibrator()) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vib.vibrate(VibrationEffect.createWaveform(new long[]{0, 220, 120, 320}, -1));
                } else {
                    vib.vibrate(450);
                }
            }
        }
    }

    private Notification buildPersistentNotification(String status) {
        Intent openIntent = new Intent(this, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(
                this,
                0,
                openIntent,
                PendingIntent.FLAG_IMMUTABLE
        );
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_jarvis_core)
                .setContentTitle("IKL JARVIS™ Active Link")
                .setContentText(status)
                .setOngoing(true)
                .setContentIntent(pi)
                .build();
    }

    private void launchIncomingCallScreen(String callId, String caller, String reason) {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String relayUrl = prefs.getString(KEY_RELAY_URL, "");

        Intent callIntent = new Intent(this, IncomingCallActivity.class);
        callIntent.putExtra(IncomingCallActivity.EXTRA_RELAY_URL, relayUrl);
        callIntent.putExtra(IncomingCallActivity.EXTRA_CALL_ID, callId);
        callIntent.putExtra(IncomingCallActivity.EXTRA_CALLER, caller);
        callIntent.putExtra(IncomingCallActivity.EXTRA_REASON, reason);
        callIntent.addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK
                        | Intent.FLAG_ACTIVITY_SINGLE_TOP
                        | Intent.FLAG_ACTIVITY_CLEAR_TOP
        );

        PendingIntent fullScreenPi = PendingIntent.getActivity(
                this,
                IncomingCallActivity.NOTIFICATION_ID_INCOMING_CALL,
                callIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_jarvis_core)
                .setContentTitle("Incoming Call: " + caller)
                .setContentText(reason)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setFullScreenIntent(fullScreenPi, true)
                .setAutoCancel(true);

        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(IncomingCallActivity.NOTIFICATION_ID_INCOMING_CALL, builder.build());
        }

        try {
            startActivity(callIntent);
        } catch (Exception ignored) {
        }
    }

    private void broadcastLine(String line) {
        Intent intent = new Intent(ACTION_NEW_UPDATE);
        intent.putExtra(EXTRA_UPDATE_LINE, line);
        sendBroadcast(intent);
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    getString(R.string.channel_name),
                    NotificationManager.IMPORTANCE_HIGH
            );
            channel.setDescription(getString(R.string.channel_desc));
            channel.enableVibration(true);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    @Override
    public void onInit(int status) {
        if (status == TextToSpeech.SUCCESS && tts != null) {
            tts.setLanguage(Locale.US);
            tts.setPitch(0.95f);
            tts.setSpeechRate(1.03f);
            ttsReady = true;
            if (pendingSpeech != null) {
                String toSay = pendingSpeech;
                pendingSpeech = null;
                speakOutLoud(toSay);
            }
        }
    }

    @Override
    public void onDestroy() {
        running = false;
        mainHandler.removeCallbacks(pollRunnable);
        networkExecutor.shutdownNow();
        if (tts != null) {
            tts.stop();
            tts.shutdown();
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
