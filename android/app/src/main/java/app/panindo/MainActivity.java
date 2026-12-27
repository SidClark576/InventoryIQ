package app.panindo;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Holds the launch logo until the page, which starts with the same logo, has loaded. No bridge means no web view: show its message.
        SplashScreen.installSplashScreen(this).setKeepOnScreenCondition(
            () -> getBridge() != null && getBridge().getWebView().getProgress() < 100
        );
        registerPlugin(PagePrinterPlugin.class);
        // Android restarts a closed app with its old intent; don't reopen an email link that was already used.
        if (savedInstanceState != null) getIntent().setData(null);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
