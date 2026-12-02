package app.maobu.fetch;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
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
            observe(new State(true, !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)));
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
        if (manager == null || manager.getActiveNetwork() == null) return State.OFFLINE;
        return new State(true, manager.isActiveNetworkMetered());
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
