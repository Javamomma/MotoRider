package com.javamomma.zama;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(RidePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
