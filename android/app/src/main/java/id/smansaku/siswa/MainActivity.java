package id.smansaku.siswa;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.location.Location;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;
import androidx.core.location.LocationManagerCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private volatile boolean shouldInterceptBack = false;
    private OnBackPressedCallback backPressedCallback;
    private ActivityResultLauncher<String[]> locationPermissionLauncher;
    private String pendingLocationCallbackName = null;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        EdgeToEdge.enable(this);

        locationPermissionLauncher = registerForActivityResult(
            new ActivityResultContracts.RequestMultiplePermissions(),
            result -> {
                String callbackName = pendingLocationCallbackName;
                pendingLocationCallbackName = null;
                if (callbackName == null) {
                    return;
                }
                if (hasLocationPermission()) {
                    fetchFreshLocation(callbackName, true);
                } else {
                    deliverLocationError(
                        callbackName,
                        "PERMISSION_DENIED",
                        "Izin lokasi ditolak. Aktifkan izin Lokasi untuk Saku Siswa di Pengaturan Android."
                    );
                }
            }
        );

        super.onCreate(savedInstanceState);

        if (getSupportActionBar() != null) {
            getSupportActionBar().hide();
        }

        if (this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().addJavascriptInterface(new AndroidNativeBridge(), "AndroidNativeBridge");
        }

        // Default status bar icons light for dark-blue login screen until main view takes over
        applyStatusBarIcons(false);

        backPressedCallback = new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = (bridge != null) ? bridge.getWebView() : null;
                if (webView != null) {
                    if (shouldInterceptBack) {
                        webView.evaluateJavascript(
                            "window.__handleAndroidBackButton && window.__handleAndroidBackButton()",
                            null
                        );
                        return;
                    }
                    if (webView.canGoBack()) {
                        webView.goBack();
                        return;
                    }
                }
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                if (!isFinishing() && !isDestroyed()) {
                    setEnabled(true);
                }
            }
        };
        getOnBackPressedDispatcher().addCallback(this, backPressedCallback);
    }

    private boolean hasLocationPermission() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void handleLocationRequest(final String callbackName) {
        if (callbackName == null || callbackName.trim().isEmpty()) {
            return;
        }
        if (!hasLocationPermission()) {
            pendingLocationCallbackName = callbackName;
            locationPermissionLauncher.launch(new String[] {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            });
            return;
        }
        fetchFreshLocation(callbackName, true);
    }

    @SuppressLint("MissingPermission")
    private void fetchFreshLocation(final String callbackName, final boolean allowFallback) {
        try {
            final LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
            if (lm == null || !LocationManagerCompat.isLocationEnabled(lm)) {
                deliverLocationError(
                    callbackName,
                    "LOCATION_DISABLED",
                    "GPS / Lokasi perangkat mati. Aktifkan Lokasi (GPS) di HP Anda lalu coba lagi."
                );
                return;
            }

            // Cek jika provider lokasi memiliki mock location aktif baru-baru ini
            Location recentMock = findRecentMockLocation(lm);
            if (recentMock != null) {
                deliverLocationSuccess(callbackName, recentMock, true, "mock-provider-check");
                return;
            }

            String provider = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && lm.isProviderEnabled(LocationManager.FUSED_PROVIDER)) {
                provider = LocationManager.FUSED_PROVIDER;
            } else if (allowFallback && lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                provider = LocationManager.GPS_PROVIDER;
            } else if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                provider = LocationManager.NETWORK_PROVIDER;
            } else if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                provider = LocationManager.GPS_PROVIDER;
            }

            if (provider == null) {
                deliverLocationError(
                    callbackName,
                    "LOCATION_DISABLED",
                    "Provider lokasi tidak aktif. Aktifkan GPS perangkat dalam mode Akurasi Tinggi."
                );
                return;
            }

            final String chosenProvider = provider;
            final CancellationSignal cancellationSignal = new CancellationSignal();
            final Handler mainHandler = new Handler(Looper.getMainLooper());
            final boolean[] settled = { false };

            final Runnable timeoutTask = () -> {
                if (settled[0]) {
                    return;
                }
                settled[0] = true;
                try {
                    cancellationSignal.cancel();
                } catch (Exception ignored) {}

                String fallbackProvider = allowFallback ? resolveFallbackProvider(lm, chosenProvider) : null;
                if (fallbackProvider != null) {
                    fetchFreshLocationWithProvider(callbackName, lm, fallbackProvider, 5000L);
                } else {
                    deliverLocationError(
                        callbackName,
                        "TIMEOUT",
                        "Gagal memperoleh sinyal GPS dalam batas waktu. Pastikan berada di area terbuka sekitar mushola."
                    );
                }
            };

            mainHandler.postDelayed(timeoutTask, 7500L);

            LocationManagerCompat.getCurrentLocation(
                lm,
                chosenProvider,
                cancellationSignal,
                ContextCompat.getMainExecutor(this),
                location -> {
                    if (settled[0]) {
                        return;
                    }
                    settled[0] = true;
                    mainHandler.removeCallbacks(timeoutTask);

                    if (location == null) {
                        String fallbackProvider = allowFallback ? resolveFallbackProvider(lm, chosenProvider) : null;
                        if (fallbackProvider != null) {
                            fetchFreshLocationWithProvider(callbackName, lm, fallbackProvider, 5000L);
                        } else {
                            deliverLocationError(
                                callbackName,
                                "POSITION_UNAVAILABLE",
                                "Lokasi perangkat tidak dapat ditentukan. Pastikan GPS aktif lalu coba lagi."
                            );
                        }
                        return;
                    }

                    deliverLocationSuccess(callbackName, location, isLocationMock(location), chosenProvider);
                }
            );
        } catch (SecurityException se) {
            deliverLocationError(
                callbackName,
                "PERMISSION_DENIED",
                "Izin lokasi ditolak oleh sistem Android."
            );
        } catch (Exception ex) {
            deliverLocationError(
                callbackName,
                "LOCATION_ERROR",
                "Gagal membaca lokasi GPS: " + (ex.getMessage() != null ? ex.getMessage() : "Kesalahan internal")
            );
        }
    }

    @SuppressLint("MissingPermission")
    private void fetchFreshLocationWithProvider(
        final String callbackName,
        final LocationManager lm,
        final String provider,
        final long timeoutMs
    ) {
        final CancellationSignal cancellationSignal = new CancellationSignal();
        final Handler mainHandler = new Handler(Looper.getMainLooper());
        final boolean[] settled = { false };

        final Runnable timeoutTask = () -> {
            if (settled[0]) {
                return;
            }
            settled[0] = true;
            try {
                cancellationSignal.cancel();
            } catch (Exception ignored) {}
            deliverLocationError(
                callbackName,
                "TIMEOUT",
                "Waktu pencarian sinyal GPS habis. Pastikan GPS aktif dan coba lagi."
            );
        };

        mainHandler.postDelayed(timeoutTask, timeoutMs);

        LocationManagerCompat.getCurrentLocation(
            lm,
            provider,
            cancellationSignal,
            ContextCompat.getMainExecutor(this),
            location -> {
                if (settled[0]) {
                    return;
                }
                settled[0] = true;
                mainHandler.removeCallbacks(timeoutTask);
                if (location == null) {
                    deliverLocationError(
                        callbackName,
                        "POSITION_UNAVAILABLE",
                        "Lokasi tidak tersedia. Aktifkan GPS dan coba beberapa saat lagi."
                    );
                    return;
                }
                deliverLocationSuccess(callbackName, location, isLocationMock(location), provider);
            }
        );
    }

    @SuppressLint("MissingPermission")
    private Location findRecentMockLocation(LocationManager lm) {
        String[] providers = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
            ? new String[] { LocationManager.GPS_PROVIDER, LocationManager.FUSED_PROVIDER, LocationManager.NETWORK_PROVIDER }
            : new String[] { LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER };
        long now = System.currentTimeMillis();
        for (String p : providers) {
            try {
                Location loc = lm.getLastKnownLocation(p);
                if (loc != null && isLocationMock(loc) && (now - loc.getTime()) < 120000L) {
                    return loc;
                }
            } catch (Exception ignored) {}
        }
        return null;
    }

    private String resolveFallbackProvider(LocationManager lm, String primaryProvider) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && LocationManager.FUSED_PROVIDER.equals(primaryProvider)) {
            if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) return LocationManager.GPS_PROVIDER;
            if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) return LocationManager.NETWORK_PROVIDER;
        } else if (LocationManager.GPS_PROVIDER.equals(primaryProvider)) {
            if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) return LocationManager.NETWORK_PROVIDER;
        } else if (LocationManager.NETWORK_PROVIDER.equals(primaryProvider)) {
            if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) return LocationManager.GPS_PROVIDER;
        }
        return null;
    }

    @SuppressWarnings("deprecation")
    private boolean isLocationMock(Location location) {
        if (location == null) {
            return false;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return location.isMock();
        }
        return location.isFromMockProvider();
    }

    private void deliverLocationSuccess(String callbackName, Location loc, boolean isMock, String provider) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("success", true);
            obj.put("lat", loc.getLatitude());
            obj.put("lng", loc.getLongitude());
            obj.put("accuracy", loc.hasAccuracy() ? loc.getAccuracy() : 999);
            obj.put("isMock", isMock);
            obj.put("provider", "android-" + provider);
            obj.put("timestamp", loc.getTime());
            dispatchLocationCallback(callbackName, obj.toString());
        } catch (Exception ignored) {}
    }

    private void deliverLocationError(String callbackName, String code, String error) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("success", false);
            obj.put("code", code);
            obj.put("error", error);
            dispatchLocationCallback(callbackName, obj.toString());
        } catch (Exception ignored) {}
    }

    private void dispatchLocationCallback(final String callbackName, final String jsonPayload) {
        runOnUiThread(() -> {
            if (bridge == null || bridge.getWebView() == null || isFinishing()) {
                return;
            }
            String safeName = callbackName.replaceAll("[^a-zA-Z0-9_]", "");
            String js = "window['" + safeName + "'] && window['" + safeName + "'](" + jsonPayload + ");";
            bridge.getWebView().evaluateJavascript(js, null);
        });
    }

    private void applyStatusBarIcons(final boolean darkIcons) {
        runOnUiThread(() -> {
            getWindow().getDecorView().setBackgroundColor(
                darkIcons ? Color.WHITE : Color.parseColor("#0f172a")
            );
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(
                getWindow(),
                getWindow().getDecorView()
            );
            if (controller != null) {
                controller.setAppearanceLightStatusBars(darkIcons);
                controller.setAppearanceLightNavigationBars(true);
            }
        });
    }

    public class AndroidNativeBridge {

        @JavascriptInterface
        public void setBackIntercept(boolean enabled) {
            shouldInterceptBack = enabled;
        }

        @JavascriptInterface
        public void setStatusBarStyle(boolean darkIcons) {
            applyStatusBarIcons(darkIcons);
        }

        @JavascriptInterface
        public void requestCurrentLocation(final String callbackName) {
            runOnUiThread(() -> handleLocationRequest(callbackName));
        }

        @JavascriptInterface
        public void printPage(final String jobName) {
            runOnUiThread(() -> {
                if (bridge == null || bridge.getWebView() == null || isFinishing()) {
                    return;
                }
                PrintManager printManager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                if (printManager != null) {
                    String title = (jobName != null && !jobName.trim().isEmpty())
                        ? jobName.trim()
                        : "Rapor Saku Siswa";
                    PrintDocumentAdapter printAdapter = bridge.getWebView().createPrintDocumentAdapter(title);
                    printManager.print(title, printAdapter, new PrintAttributes.Builder().build());
                }
            });
        }

        @JavascriptInterface
        public boolean openExternalUrl(final String url) {
            try {
                if (url == null || url.trim().isEmpty()) {
                    return false;
                }
                Uri uri = Uri.parse(url.trim());
                String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";
                if (!"https".equals(scheme) && !"http".equals(scheme) && !"mailto".equals(scheme)) {
                    return false;
                }
                Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
                return true;
            } catch (ActivityNotFoundException | SecurityException e) {
                return false;
            }
        }
    }
}
