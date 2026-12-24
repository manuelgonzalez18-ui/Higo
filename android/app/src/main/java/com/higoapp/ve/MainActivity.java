package com.higoapp.ve;

import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.WindowManager;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static volatile boolean inForeground = false;

    public static boolean isInForeground() {
        return inForeground;
    }

    @Override
    public void onStart() {
        super.onStart();
        inForeground = true;
    }

    @Override
    public void onStop() {
        inForeground = false;
        super.onStop();
    }

    // BridgeActivity inflates the WebView before calling load(). Refresh its
    // resource cache once per installed version, before the bridge loads index.html.
    // Do not clear WebStorage, cookies, app data, or authentication state.
    @Override
    protected void load() {
        try {
            PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
            long version = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? info.getLongVersionCode() : info.versionCode;
            SharedPreferences prefs = getSharedPreferences("higo_web_assets", MODE_PRIVATE);
            if (prefs.getLong("last_initialized_version", -1L) != version) {
                WebView webView = findViewById(com.getcapacitor.android.R.id.webview);
                if (webView != null) {
                    webView.clearCache(true);
                    prefs.edit().putLong("last_initialized_version", version).apply();
                }
            }
        } catch (PackageManager.NameNotFoundException | RuntimeException error) {
            // A cache refresh failure must not prevent the app from opening.
            Log.w("HigoUpdate", "Could not refresh the WebView resource cache", error);
        }
        super.load();
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(OverlayPlugin.class);
        super.onCreate(savedInstanceState);

        // Allow showing over lock screen
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(
                    WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED |
                    WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD |
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON |
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            );
        }
    }
}
