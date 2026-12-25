package app.panindo;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(PagePrinterPlugin.class);
        // Android restarts a closed app with its old intent; don't reopen an email link that was already used.
        if (savedInstanceState != null) getIntent().setData(null);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
