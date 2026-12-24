package app.maobu.fetch;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

/** Monitors the application's default network for the lifetime of the download engine. */
final class TransferNetwork {
    static final class State {
        static final State OFFLINE = new State(false, false);
        final boolean online;
        final boolean metered;

        State(boolean online, boolean metered) {
            this.online = online;
            this.metered = metered;
        }
    }

    private final ConnectivityManager manager;
    private final Executor commands;
    private final Consumer<State> onState;
    private final AtomicBoolean queued = new AtomicBoolean();
    private volatile State observed;
    private final ConnectivityManager.NetworkCallback callback = new ConnectivityManager.NetworkCallback() {
        @Override public void onCapabilitiesChanged(Network network, NetworkCapabilities capabilities) {
            observe(new State(true, isMetered(capabilities)));
        }

        @Override public void onLost(Network network) { observe(State.OFFLINE); }
    };

    TransferNetwork(Context context, Executor commands, Consumer<State> onState) {
        manager = context.getSystemService(ConnectivityManager.class);
        this.commands = commands;
        this.onState = onState;
    }

    void start() { manager.registerDefaultNetworkCallback(callback); }

    State current() {
        State snapshot = observed;
        if (snapshot != null) return snapshot;
        // Before the first callback, read the status outside the callback thread.
        if (manager == null) return State.OFFLINE;
        Network active = manager.getActiveNetwork();
        if (active == null) return State.OFFLINE;
        return new State(true, isMetered(manager.getNetworkCapabilities(active)));
    }

    private boolean isMetered(NetworkCapabilities capabilities) {
        if (capabilities == null) return manager != null && manager.isActiveNetworkMetered();
        if (hasUnmeteredCapability(capabilities)) return false;
        if (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
            // Android VPN services (Clash/Mihomo/v2rayNG/sing-box) frequently omit setMetered(false)
            // even on unmetered Wi-Fi. Check the underlying non-VPN transport so Wi-Fi+VPN downloads
            // are not falsely frozen by metered_auto_pause while cellular+VPN still pauses accurately.
            Boolean underlying = underlyingNonVpnMetered();
            if (underlying != null) return underlying;
            if (manager != null && !manager.isActiveNetworkMetered()) return false;
        }
        return true;
    }

    private static boolean hasUnmeteredCapability(NetworkCapabilities capabilities) {
        return capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
                || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_TEMPORARILY_NOT_METERED));
    }

    @SuppressWarnings("deprecation")
    private Boolean underlyingNonVpnMetered() {
        if (manager == null) return null;
        boolean foundNonVpn = false;
        for (Network net : manager.getAllNetworks()) {
            NetworkCapabilities caps = manager.getNetworkCapabilities(net);
            if (caps == null || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) continue;
            if (!caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) continue;
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                    || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) {
                if (hasUnmeteredCapability(caps)) return false;
                foundNonVpn = true;
            } else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) {
                foundNonVpn = true;
            }
        }
        return foundNonVpn ? Boolean.TRUE : null;
    }

    void refresh() {
        if (queued.compareAndSet(false, true)) commands.execute(() -> {
            queued.set(false);
            onState.accept(current());
        });
    }

    private void observe(State state) {
        State previous = observed;
        observed = state;
        if (previous == null || previous.online != state.online || previous.metered != state.metered) refresh();
    }
}
