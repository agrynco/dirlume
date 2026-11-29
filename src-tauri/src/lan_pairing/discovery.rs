use std::{
    net::{IpAddr, Ipv4Addr, SocketAddrV4},
    sync::Arc,
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tokio::net::UdpSocket;
use url::{Host, Url};

use super::{public_id, Signed, State};
use crate::lan_group::{now, valid_ip};

pub(super) const PORT: u16 = 45743;
const DESTINATION: SocketAddrV4 = SocketAddrV4::new(Ipv4Addr::new(239, 255, 73, 42), PORT);
const MAX_PACKET: usize = 1600;
const MAX_PEERS: usize = 128;
const LIFETIME: Duration = Duration::from_secs(12);
pub(super) const DOMAIN: &[u8] = b"Dirlume LAN pairing discovery v1";

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Card {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) address: Url,
    pub(super) certificate: String,
    pub(super) time: u64,
}

pub(super) struct Seen {
    pub(super) card: Card,
    pub(super) latest: Instant,
}

impl Seen {
    pub(super) fn online(&self) -> bool {
        self.latest.elapsed() < LIFETIME
    }
}

fn read(packet: &[u8], sender: IpAddr) -> Option<Card> {
    let signed: Signed<Card> = serde_json::from_slice(packet).ok()?;
    let card = &signed.payload;
    if !matches!(card.address.host(), Some(Host::Ipv4(ip)) if sender == IpAddr::V4(ip) && valid_ip(ip))
        || card.address.scheme() != "https"
        || card.address.port().is_none()
        || card.address.path() != "/"
        || !card.address.username().is_empty()
        || card.address.password().is_some()
        || card.address.query().is_some()
        || card.address.fragment().is_some()
        || card.certificate.is_empty()
        || card.certificate.len() >= MAX_PACKET
        || card.name.trim().is_empty()
        || card.name.len() > 255
        || card.name.chars().any(char::is_control)
        || now().abs_diff(card.time) > 15
    {
        return None;
    }
    signed.verify(DOMAIN, &public_id(&card.id)?).ok()?;
    Some(signed.payload)
}

pub(super) async fn listen(socket: UdpSocket, mut own: Card, state: Arc<State>) {
    let mut interval = tokio::time::interval(Duration::from_secs(2));
    let mut bytes = [0; MAX_PACKET + 1];
    loop {
        tokio::select! {
            _ = interval.tick() => {
                own.time = now();
                if let Ok(packet) = Signed::new(DOMAIN, own.clone(), &state.signer)
                    .and_then(|value| serde_json::to_vec(&value).map_err(crate::message)) {
                    let _ = socket.send_to(&packet, DESTINATION).await;
                }
            }
            received = socket.recv_from(&mut bytes) => {
                let Ok((length, sender)) = received else { break };
                if length > MAX_PACKET { continue }
                let Some(card) = read(&bytes[..length], sender.ip()) else { continue };
                if card.id == own.id { continue }
                let mut inner = state.inner.lock().await;
                if inner.seen.get(&card.id).is_some_and(|old| card.time <= old.card.time) { continue }
                inner.seen.retain(|id, seen| seen.online() || id == &card.id);
                if inner.seen.len() < MAX_PEERS || inner.seen.contains_key(&card.id) {
                    inner.seen.insert(card.id.clone(), Seen { card, latest: Instant::now() });
                }
            }
        }
    }
}
