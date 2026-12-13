package com.ikltechnologies.jarvisclient;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

public class MainActivity extends AppCompatActivity {

    private EditText etRelayUrl;
    private Button btnToggleLink;
    private Button btnTestVoiceAlert;
    private CheckBox cbAutoSpeak;
    private TextView tvConnectionStatus;
    private TextView tvFeedLog;
    private boolean linkArmed = false;

    private final BroadcastReceiver updateReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null) return;
            String line = intent.getStringExtra(JarvisAlertService.EXTRA_UPDATE_LINE);
            if (line != null && !line.isEmpty()) {
                appendLog(line);
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        etRelayUrl = findViewById(R.id.etRelayUrl);
        btnToggleLink = findViewById(R.id.btnToggleLink);
        btnTestVoiceAlert = findViewById(R.id.btnTestVoiceAlert);
        cbAutoSpeak = findViewById(R.id.cbAutoSpeak);
        tvConnectionStatus = findViewById(R.id.tvConnectionStatus);
        tvFeedLog = findViewById(R.id.tvFeedLog);

        SharedPreferences prefs = getSharedPreferences(JarvisAlertService.PREFS_NAME, MODE_PRIVATE);
        etRelayUrl.setText(prefs.getString(JarvisAlertService.KEY_RELAY_URL, ""));
        cbAutoSpeak.setChecked(prefs.getBoolean(JarvisAlertService.KEY_AUTO_SPEAK, true));

        cbAutoSpeak.setOnCheckedChangeListener((buttonView, isChecked) ->
                prefs.edit().putBoolean(JarvisAlertService.KEY_AUTO_SPEAK, isChecked).apply()
        );

        btnToggleLink.setOnClickListener(v -> {
            String url = etRelayUrl.getText().toString().trim();
            prefs.edit().putString(JarvisAlertService.KEY_RELAY_URL, url).apply();

            if (!linkArmed) {
                requestNotificationPermissionIfNeeded();
                startRemoteService(null);
                linkArmed = true;
                btnToggleLink.setText("DISARM LINK");
                tvConnectionStatus.setText("STATUS: ARMED (ANY NETWORK)");
                appendLog("Remote link armed for: " + (url.isEmpty() ? "[NO URL SET YET]" : url));
            } else {
                stopRemoteService();
                linkArmed = false;
                btnToggleLink.setText("ARM LINK");
                tvConnectionStatus.setText("STATUS: STANDBY");
                appendLog("Remote link disarmed.");
            }
        });

        btnTestVoiceAlert.setOnClickListener(v -> {
            requestNotificationPermissionIfNeeded();
            String msg = "Boss, home sensor check active. Everything at home is standing by while you're out.";
            appendLog("[TEST ALERT] " + msg);
            startRemoteService(msg);
            tvConnectionStatus.setText("STATUS: ALERT TEST SENT");
        });
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                        this,
                        new String[]{Manifest.permission.POST_NOTIFICATIONS},
                        409
                );
            }
        }
    }

    private void startRemoteService(String speakNow) {
        Intent intent = new Intent(this, JarvisAlertService.class);
        intent.setAction(JarvisAlertService.ACTION_START);
        if (speakNow != null) {
            intent.putExtra(JarvisAlertService.EXTRA_SPEAK_NOW, speakNow);
        }
        ContextCompat.startForegroundService(this, intent);
    }

    private void stopRemoteService() {
        Intent intent = new Intent(this, JarvisAlertService.class);
        intent.setAction(JarvisAlertService.ACTION_STOP);
        startService(intent);
    }

    private void appendLog(String line) {
        String stamp = new SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(new Date());
        String current = tvFeedLog.getText().toString();
        tvFeedLog.setText("[" + stamp + "] " + line + "\n" + current);
    }

    @Override
    protected void onResume() {
        super.onResume();
        IntentFilter filter = new IntentFilter(JarvisAlertService.ACTION_NEW_UPDATE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(updateReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(updateReceiver, filter);
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        try {
            unregisterReceiver(updateReceiver);
        } catch (Exception ignored) {}
    }
}