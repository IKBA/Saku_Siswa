package id.smansaku.siswa;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private volatile boolean shouldInterceptBack = false;
    private OnBackPressedCallback backPressedCallback;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        EdgeToEdge.enable(this);
        super.onCreate(savedInstanceState);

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

    private void applyStatusBarIcons(final boolean darkIcons) {
        runOnUiThread(() -> {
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
