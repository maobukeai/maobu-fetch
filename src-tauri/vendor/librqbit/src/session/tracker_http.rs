//! Swap only HTTP announces on a proxy change. Peer sockets, UDP trackers and
//! the managed torrent handles keep running in the same session.
use super::{Id20, PeerRxTorrentInfo, PeerStream, Session, merge_two_optional_streams};
use anyhow::Context;
use futures::{StreamExt, stream};
use reqwest::Client;
use std::{collections::HashSet, sync::Arc, time::Duration};
use tracker_comms::TrackerComms;
use url::Url;

pub(super) fn build_client(
    proxy_url: Option<&str>,
    direct: bool,
    user_agent: &str,
    _bind_device: Option<&str>,
) -> anyhow::Result<Client> {
    let mut builder = Client::builder().user_agent(user_agent);
    if let Some(url) = proxy_url {
        let proxy = reqwest::Proxy::all(url)
            .map_err(reqwest::Error::without_url)
            .context("error creating proxy for HTTP")?;
        builder = builder.proxy(proxy);
    } else {
        if direct {
            builder = builder.no_proxy();
        }
        #[cfg(not(windows))]
        if let Some(device) = _bind_device {
            builder = builder.interface(device);
        }
    }
    builder.build().context("error building HTTP(S) client")
}

impl Session {
    /// A failed rebuild leaves the current client and its monitors untouched.
    pub fn update_http_proxy(&self, proxy_url: Option<&str>, direct: bool) -> anyhow::Result<()> {
        let client = build_client(
            proxy_url,
            direct,
            self.client_name_and_version(),
            self.http_bind_device.as_deref(),
        )?;
        self.reqwest_client.send_replace(client);
        Ok(())
    }

    pub(super) fn tracker_peers(
        self: &Arc<Self>,
        info_hash: Id20,
        trackers: Vec<Url>,
        interval: Option<Duration>,
    ) -> Option<PeerStream> {
        let (http, udp): (HashSet<_>, HashSet<_>) = trackers
            .into_iter()
            .partition(|url| matches!(url.scheme(), "http" | "https"));
        let session = self.clone();
        let start = move |urls, client| {
            TrackerComms::start(
                info_hash,
                session.peer_id,
                urls,
                Box::new(PeerRxTorrentInfo {
                    info_hash,
                    session: session.clone(),
                }),
                interval,
                session.announce_port().unwrap_or(4240),
                client,
                session.udp_tracker_client.clone(),
            )
        };
        let udp_rx = start(udp, self.reqwest_client.borrow().clone());
        if http.is_empty() {
            return udp_rx;
        }
        let mut changes = self.reqwest_client.subscribe();
        let current = start(http.clone(), changes.borrow_and_update().clone());
        let state = (changes, current, move |client| start(http.clone(), client));
        let http_rx = stream::unfold(state, |(mut changes, mut current, restart)| async move {
            loop {
                tokio::select! {
                    biased;
                    changed = changes.changed() => {
                        changed.ok()?;
                        current = restart(changes.borrow_and_update().clone());
                    }
                    peer = current.as_mut()?.next() => {
                        return Some((peer?, (changes, current, restart)));
                    }
                }
            }
        });
        merge_two_optional_streams(udp_rx, Some(http_rx.boxed()))
    }
}
