use std::{
    collections::BTreeMap,
    net::Ipv4Addr,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, RwLock,
    },
    time::{Duration, Instant},
};

use axum::{
    extract::{DefaultBodyLimit, State as RouteState},
    routing::post,
    Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{redirect::Policy, Certificate, Client};
use ring::{
    digest, hmac,
    rand::{SecureRandom, SystemRandom},
    signature::{self, Ed25519KeyPair, KeyPair},
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use subtle::ConstantTimeEq;
use tauri::{AppHandle, Manager, State as TauriState};
use tokio::{
    sync::{oneshot, Mutex, Notify, OnceCell},
    task::JoinHandle,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};

use crate::{
    lan_group::{discovery_socket, now, valid_ip, Peer},
    local, message,
    protocol::{computer_name, Invitation},
    server::DesktopServer,
    Result,
};

mod discovery;
mod store;
#[cfg(test)]
mod tests;
use discovery::{Card, Seen};
use store::{Database, Store};

const LIFETIME: Duration = Duration::from_secs(90);
const REPLAY_WINDOW: Duration = Duration::from_secs(240);
const DOMAIN: &[u8] = b"Dirlume LAN pairing control v1";
const OFFLINE: &str = "The Dirlume LAN computer is offline.";
const EXPIRED: &str = "The pairing attempt expired. Start again.";
const CANCELED: &str = "Pairing canceled.";
const REJECTED: &str = "The number did not match. Start a new pairing attempt.";
const BUSY: &str = "A pairing attempt is already in progress.";
const INVALID: &str = "The pairing request could not be verified.";
pub(crate) const PAIRED_PREFIX: &str = "paired:";

#[derive(Clone, Deserialize, Serialize)]
struct PairPeer {
    name: String,
    attempt: Uuid,
    secret: [u8; 32],
}

impl Drop for PairPeer {
    fn drop(&mut self) {
        self.secret.zeroize();
    }
}

fn bearer(secret: &[u8; 32], certificate: &str) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret);
    let tag = hmac::sign(
        &key,
        &[b"Dirlume paired HTTPS bearer v1\0", certificate.as_bytes()].concat(),
    );
    URL_SAFE_NO_PAD.encode(tag.as_ref())
}

#[derive(Default)]
pub(crate) struct PairAccess {
    headers: RwLock<Vec<Zeroizing<String>>>,
    pub(crate) writable: Arc<AtomicBool>,
}

impl PairAccess {
    pub(crate) fn authorizes(&self, header: &[u8]) -> bool {
        self.headers.read().is_ok_and(|headers| {
            headers
                .iter()
                .fold(subtle::Choice::from(0), |matched, candidate| {
                    matched | header.ct_eq(candidate.as_bytes())
                })
                .into()
        })
    }

    fn update(&self, certificate: Option<&str>, peers: &BTreeMap<String, PairPeer>) -> Result<()> {
        let mut headers = self.headers.write().map_err(message)?;
        *headers = certificate.map_or_else(Vec::new, |certificate| {
            peers
                .values()
                .map(|peer| Zeroizing::new(format!("Bearer {}", bearer(&peer.secret, certificate))))
                .collect()
        });
        Ok(())
    }
}

fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "Could not generate pairing data.")?;
    Ok(bytes)
}

fn below(limit: u8) -> Result<u8> {
    let end = u8::MAX - u8::MAX % limit;
    loop {
        let [value] = random()?;
        if value < end {
            return Ok(value % limit);
        }
    }
}

fn choices(number: u8) -> Result<[u8; 4]> {
    let mut values = [number; 4];
    for index in 1..values.len() {
        loop {
            let candidate = 10 + below(90)?;
            if !values[..index].contains(&candidate) {
                values[index] = candidate;
                break;
            }
        }
    }
    for index in (1..values.len()).rev() {
        values.swap(index, below((index + 1) as u8)? as usize);
    }
    Ok(values)
}

fn control_domain(route: &str) -> Vec<u8> {
    [DOMAIN, b"\0", route.as_bytes()].concat()
}

fn public_id(id: &str) -> Option<[u8; 32]> {
    URL_SAFE_NO_PAD.decode(id).ok()?.try_into().ok()
}

#[derive(Serialize, Deserialize)]
struct Signed<T> {
    payload: T,
    signature: String,
}

impl<T: Serialize> Signed<T> {
    fn bytes(domain: &[u8], payload: &T) -> Result<Vec<u8>> {
        let mut bytes = domain.to_vec();
        bytes.push(0);
        serde_json::to_writer(&mut bytes, payload).map_err(message)?;
        Ok(bytes)
    }

    fn new(domain: &[u8], payload: T, signer: &Ed25519KeyPair) -> Result<Self> {
        let bytes = Zeroizing::new(Self::bytes(domain, &payload)?);
        let signature = URL_SAFE_NO_PAD.encode(signer.sign(&bytes));
        Ok(Self { payload, signature })
    }

    fn verify(&self, domain: &[u8], key: &[u8; 32]) -> Result<()> {
        let bytes = Zeroizing::new(Self::bytes(domain, &self.payload)?);
        let signature = URL_SAFE_NO_PAD
            .decode(&self.signature)
            .map_err(|_| INVALID)?;
        signature::UnparsedPublicKey::new(&signature::ED25519, key)
            .verify(&bytes, &signature)
            .map_err(|_| INVALID.to_owned())
    }
}

#[derive(Serialize, Deserialize)]
struct Control<T> {
    from: String,
    to: String,
    attempt: Uuid,
    time: u64,
    data: T,
}

fn commitment(from: &str, to: &str, attempt: Uuid, nonce: &[u8; 32]) -> [u8; 32] {
    let mut hash = digest::Context::new(&digest::SHA256);
    hash.update(b"Dirlume LAN pairing commitment v1\0");
    hash.update(from.as_bytes());
    hash.update(to.as_bytes());
    hash.update(attempt.as_bytes());
    hash.update(nonce);
    hash.finish()
        .as_ref()
        .try_into()
        .expect("SHA-256 digest length")
}

fn match_number(commitment: &[u8; 32], challenge: &[u8; 32]) -> u8 {
    let key = hmac::Key::new(hmac::HMAC_SHA256, challenge);
    let tag = hmac::sign(&key, commitment);
    let sample = u32::from_be_bytes(tag.as_ref()[..4].try_into().expect("SHA-256 tag length"));
    10 + (sample % 90) as u8
}

#[derive(Serialize, Deserialize)]
struct Commit {
    grant: Uuid,
    secret: [u8; 32],
}

impl Drop for Commit {
    fn drop(&mut self) {
        self.secret.zeroize();
    }
}

enum IncomingPhase {
    Prepared {
        commitment: [u8; 32],
        challenge: [u8; 32],
    },
    Choosing {
        number: u8,
        choices: [u8; 4],
        reply: oneshot::Sender<Result<Uuid>>,
    },
    Approved(Uuid),
}

enum Direction {
    Incoming(IncomingPhase),
    Outgoing {
        number: Option<u8>,
        cancel: CancellationToken,
        finishing: bool,
    },
}

struct Attempt {
    id: Uuid,
    peer: Card,
    expires: Instant,
    direction: Direction,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PairNotice {
    id: Uuid,
    error: Option<String>,
    peer: String,
    incoming: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PairAttempt {
    id: Uuid,
    peer: String,
    incoming: bool,
    number: Option<u8>,
    choices: Option<[u8; 4]>,
    finishing: bool,
}

impl Attempt {
    fn public(&self) -> Option<PairAttempt> {
        let (incoming, number, choices, finishing) = match &self.direction {
            Direction::Incoming(IncomingPhase::Prepared { .. }) => return None,
            Direction::Incoming(IncomingPhase::Choosing { choices, .. }) => {
                (true, None, Some(*choices), false)
            }
            Direction::Incoming(IncomingPhase::Approved(_)) => (true, None, None, true),
            Direction::Outgoing {
                number, finishing, ..
            } => (false, *number, None, *finishing),
        };
        Some(PairAttempt {
            id: self.id,
            peer: self.peer.name.clone(),
            incoming,
            number,
            choices,
            finishing,
        })
    }
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PairStatus {
    available: Vec<Peer>,
    paired: Vec<Peer>,
    attempt: Option<PairAttempt>,
    notice: Option<PairNotice>,
    writable: bool,
    discovering: bool,
    discovery_enabled: bool,
    storage_restore_required: bool,
    storage_error: Option<String>,
}

struct Inner {
    database: Database,
    local: Option<Card>,
    seen: BTreeMap<String, Seen>,
    replay: BTreeMap<Uuid, Instant>,
    attempts: BTreeMap<String, Instant>,
    pending: Option<Attempt>,
    notice: Option<PairNotice>,
}

impl Inner {
    fn prune(&mut self) {
        let now = Instant::now();
        self.replay.retain(|_, until| *until > now);
        self.attempts.retain(|_, until| *until > now);
        if self
            .pending
            .as_ref()
            .is_some_and(|attempt| attempt.expires <= now)
        {
            self.finish(Some(EXPIRED.to_owned()));
        }
    }

    fn finish(&mut self, error: Option<String>) {
        if let Some(attempt) = self.pending.take() {
            let incoming = matches!(attempt.direction, Direction::Incoming(_));
            if let Direction::Incoming(IncomingPhase::Choosing { reply, .. }) = attempt.direction {
                let _ = reply.send(Err(error.clone().unwrap_or_else(|| CANCELED.to_owned())));
            }
            self.notice = Some(PairNotice {
                id: attempt.id,
                error,
                peer: attempt.peer.name,
                incoming,
            });
        }
    }

    fn current(&mut self, id: Uuid, peer: &str) -> Result<&mut Attempt> {
        self.prune();
        self.pending
            .as_mut()
            .filter(|attempt| attempt.id == id && attempt.peer.id == peer)
            .ok_or_else(|| EXPIRED.to_owned())
    }

    fn peer(&self, id: &str) -> Result<Card> {
        self.seen
            .get(id)
            .filter(|peer| peer.online())
            .map(|peer| peer.card.clone())
            .ok_or_else(|| OFFLINE.to_owned())
    }

    fn save(&mut self, access: &PairAccess, id: String, peer: Option<PairPeer>) -> Result<()> {
        let mut peers = self.database.peers.clone();
        if let Some(peer) = peer {
            peers.insert(id, peer);
        } else {
            peers.remove(&id);
        }
        self.database.save(&peers, self.database.writable)?;
        access.update(
            self.local.as_ref().map(|card| card.certificate.as_str()),
            &peers,
        )?;
        self.database.peers = peers;
        Ok(())
    }
}

struct State {
    signer: Ed25519KeyPair,
    id: String,
    inner: Mutex<Inner>,
    access: Arc<PairAccess>,
}

impl State {
    fn new(database: Database) -> Result<Self> {
        let signer = database.identity.signer()?;
        let id = URL_SAFE_NO_PAD.encode(signer.public_key().as_ref());
        let access = Arc::new(PairAccess {
            writable: Arc::new(AtomicBool::new(database.writable)),
            ..PairAccess::default()
        });
        Ok(Self {
            signer,
            id,
            inner: Mutex::new(Inner {
                database,
                local: None,
                seen: BTreeMap::new(),
                replay: BTreeMap::new(),
                attempts: BTreeMap::new(),
                pending: None,
                notice: None,
            }),
            access,
        })
    }

    async fn set_writable(&self, writable: bool) -> Result<()> {
        let mut inner = self.inner.lock().await;
        let database = &mut inner.database;
        if database.writable != writable {
            database.save(&database.peers, writable)?;
            database.writable = writable;
        }
        self.access.writable.store(writable, Ordering::Release);
        Ok(())
    }

    fn verify<T: Serialize>(&self, route: &str, value: &Signed<Control<T>>) -> Result<()> {
        let sender = public_id(&value.payload.from).ok_or(INVALID)?;
        if value.payload.to != self.id
            || value.payload.from == self.id
            || now().abs_diff(value.payload.time) > LIFETIME.as_secs()
        {
            return Err(INVALID.to_owned());
        }
        value.verify(&control_domain(route), &sender)
    }

    async fn send<T: Serialize, R: DeserializeOwned>(
        &self,
        peer: &Card,
        client: &Client,
        route: &str,
        attempt: Uuid,
        data: T,
        timeout: Duration,
    ) -> Result<R> {
        let payload = Control {
            from: self.id.clone(),
            to: peer.id.clone(),
            attempt,
            time: now(),
            data,
        };
        let signed = Signed::new(&control_domain(route), payload, &self.signer)?;
        let address = peer.address.join(route).map_err(message)?;
        let response = client
            .post(address)
            .json(&signed)
            .timeout(timeout)
            .send()
            .await
            .map_err(|error| if error.is_timeout() { EXPIRED } else { OFFLINE }.to_owned())?;
        let response = response.error_for_status().map_err(message)?;
        let bytes = crate::desktop::collect_response(response, 2049).await?;
        if bytes.len() > 2048 {
            return Err(INVALID.to_owned());
        }
        serde_json::from_slice::<Result<R>>(&bytes).map_err(message)?
    }
}

fn client(peer: &Card) -> Result<Client> {
    let certificate = URL_SAFE_NO_PAD.decode(&peer.certificate).map_err(message)?;
    Client::builder()
        .tls_built_in_root_certs(false)
        .add_root_certificate(Certificate::from_der(&certificate).map_err(message)?)
        .https_only(true)
        .no_proxy()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .build()
        .map_err(message)
}

fn routes(state: Arc<State>) -> Router {
    Router::new()
        .route("/v1/pair/prepare", post(prepare))
        .route("/v1/pair/reveal", post(reveal))
        .route("/v1/pair/commit", post(commit))
        .route("/v1/pair/cancel", post(cancel))
        .layer(DefaultBodyLimit::max(2 * 1024))
        .with_state(state)
}

async fn prepare(
    RouteState(state): RouteState<Arc<State>>,
    Json(value): Json<Signed<Control<[u8; 32]>>>,
) -> Json<Result<[u8; 32]>> {
    Json(
        async {
            state.verify("v1/pair/prepare", &value)?;
            let request = value.payload;
            let mut inner = state.inner.lock().await;
            inner.prune();
            if inner.pending.is_some() {
                return Err(BUSY.to_owned());
            }
            if inner.replay.contains_key(&request.attempt)
                || inner.attempts.contains_key(&request.from)
                || inner.replay.len() >= 256
                || inner.local.is_none()
            {
                return Err(INVALID.to_owned());
            }
            let peer = inner.peer(&request.from)?;
            let challenge = random()?;
            let expires = Instant::now() + LIFETIME;
            inner
                .replay
                .insert(request.attempt, Instant::now() + REPLAY_WINDOW);
            inner
                .attempts
                .insert(request.from, Instant::now() + Duration::from_secs(5));
            inner.notice = None;
            inner.pending = Some(Attempt {
                id: request.attempt,
                peer,
                expires,
                direction: Direction::Incoming(IncomingPhase::Prepared {
                    commitment: request.data,
                    challenge,
                }),
            });
            Ok(challenge)
        }
        .await,
    )
}

async fn reveal(
    RouteState(state): RouteState<Arc<State>>,
    Json(value): Json<Signed<Control<[u8; 32]>>>,
) -> Json<Result<Uuid>> {
    Json(
        async {
            state.verify("v1/pair/reveal", &value)?;
            let request = value.payload;
            let (answer, deadline) = {
                let mut inner = state.inner.lock().await;
                let attempt = inner.current(request.attempt, &request.from)?;
                let Direction::Incoming(IncomingPhase::Prepared {
                    commitment: saved,
                    challenge,
                }) = &attempt.direction
                else {
                    return Err(INVALID.to_owned());
                };
                let actual = commitment(&request.from, &state.id, request.attempt, &request.data);
                if !bool::from(actual.ct_eq(saved)) {
                    inner.finish(Some(INVALID.to_owned()));
                    return Err(INVALID.to_owned());
                }
                let number = match_number(saved, challenge);
                let (reply, answer) = oneshot::channel();
                attempt.direction = Direction::Incoming(IncomingPhase::Choosing {
                    number,
                    choices: choices(number)?,
                    reply,
                });
                (answer, attempt.expires)
            };
            tokio::time::timeout_at(deadline.into(), answer)
                .await
                .map_err(|_| EXPIRED)?
                .map_err(|_| CANCELED)?
        }
        .await,
    )
}

async fn commit(
    RouteState(state): RouteState<Arc<State>>,
    Json(value): Json<Signed<Control<Commit>>>,
) -> Json<Result<()>> {
    Json(async {
        state.verify("v1/pair/commit", &value)?;
        let request = value.payload;
        let mut inner = state.inner.lock().await;
        if inner.database.peers.get(&request.from).is_some_and(|peer|
            peer.attempt == request.attempt && bool::from(peer.secret.ct_eq(&request.data.secret))) {
            return Ok(());
        }
        let attempt = inner.current(request.attempt, &request.from)?;
        if !matches!(&attempt.direction, Direction::Incoming(IncomingPhase::Approved(grant)) if *grant == request.data.grant) {
            return Err(INVALID.to_owned());
        }
        let peer = PairPeer { name: attempt.peer.name.clone(), attempt: request.attempt, secret: request.data.secret };
        let result = inner.save(&state.access, request.from, Some(peer));
        inner.finish(result.as_ref().err().cloned());
        result
    }.await)
}

async fn cancel(
    RouteState(state): RouteState<Arc<State>>,
    Json(value): Json<Signed<Control<()>>>,
) -> Json<Result<()>> {
    Json(
        async {
            state.verify("v1/pair/cancel", &value)?;
            let request = value.payload;
            let mut inner = state.inner.lock().await;
            inner.prune();
            if inner.pending.as_ref().is_some_and(|attempt| {
                attempt.id == request.attempt
                    && attempt.peer.id == request.from
                    && matches!(attempt.direction, Direction::Incoming(_))
            }) {
                inner.finish(Some(CANCELED.to_owned()));
            }
            Ok(())
        }
        .await,
    )
}

struct Network {
    ip: Ipv4Addr,
    server: DesktopServer,
    discovery: JoinHandle<()>,
}

impl Drop for Network {
    fn drop(&mut self) {
        self.discovery.abort();
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum StorageLoad {
    Saved,
    DeferSaved,
    Explicit,
}

impl StorageLoad {
    // A new macOS build can require Keychain approval even for an existing item.
    const STARTUP: Self = if cfg!(target_os = "macos") {
        Self::DeferSaved
    } else {
        Self::Saved
    };
}

pub(crate) struct Pairing {
    store: Option<Store>,
    state: OnceCell<Arc<State>>,
    storage_error: Mutex<Option<String>>,
    storage_restore_required: AtomicBool,
    network: Mutex<Option<Network>>,
    discovery_requested: AtomicBool,
    discovery_changed: Notify,
    fixture_ip: Option<Ipv4Addr>,
}

impl Pairing {
    pub(crate) fn new(profile: String, directory: Option<PathBuf>) -> Self {
        let fixture_ip =
            if cfg!(feature = "ui-automation") && std::env::var_os("DIRLUME_CDP_PORT").is_some() {
                std::env::var("DIRLUME_TEST_PAIRING_IP")
                    .ok()
                    .and_then(|ip| ip.parse::<Ipv4Addr>().ok())
                    .filter(Ipv4Addr::is_loopback)
            } else {
                None
            };
        Self {
            store: directory.map(|directory| Store { directory, profile }),
            state: OnceCell::new(),
            storage_error: Mutex::default(),
            storage_restore_required: AtomicBool::default(),
            network: Mutex::default(),
            discovery_requested: AtomicBool::default(),
            discovery_changed: Notify::new(),
            fixture_ip,
        }
    }

    async fn state(&self) -> Result<&Arc<State>> {
        if let Some(state) = self.state.get() {
            return Ok(state);
        }
        let error = self.storage_error.lock().await;
        self.state.get().ok_or_else(|| {
            error
                .clone()
                .unwrap_or_else(|| "Start Dirlume LAN discovery first.".to_owned())
        })
    }

    async fn initialize(
        &self,
        load: StorageLoad,
        open: impl FnOnce(Option<&Store>) -> Result<Database> + Send + 'static,
    ) -> Result<()> {
        // Serialize credential requests, and retain a denial until a user chooses to retry.
        let mut error = self.storage_error.lock().await;
        if self.state.get().is_some() {
            return Ok(());
        }
        if let Some(error) = error.as_ref().filter(|_| load != StorageLoad::Explicit) {
            return Err(error.clone());
        }
        let store = self.store.clone();
        let result = tokio::task::spawn_blocking(move || {
            if load != StorageLoad::Explicit {
                let saved = store
                    .as_ref()
                    .map(Store::has_saved_pairing)
                    .transpose()?
                    .unwrap_or(false);
                if !saved || load == StorageLoad::DeferSaved {
                    return Ok((None, saved));
                }
            }
            open(store.as_ref())
                .and_then(State::new)
                .map(Arc::new)
                .map(|state| (Some(state), false))
        })
        .await
        .map_err(message)
        .and_then(|result| result);
        match result {
            Ok((state, restore_required)) => {
                self.storage_restore_required
                    .store(restore_required, Ordering::Release);
                if let Some(state) = state {
                    let _ = self.state.set(state);
                }
                *error = None;
                Ok(())
            }
            Err(failure) => {
                *error = Some(failure.clone());
                Err(failure)
            }
        }
    }

    fn discovery_available(&self) -> bool {
        self.store.is_some() || self.fixture_ip.is_some()
    }

    fn discovery_enabled(&self, inner: &Inner) -> bool {
        self.discovery_requested.load(Ordering::Acquire) || !inner.database.peers.is_empty()
    }

    pub(crate) fn refresh_discovery(&self) {
        self.discovery_changed.notify_one();
    }

    async fn network(&self, ip: Option<Ipv4Addr>) -> Result<()> {
        let state = self.state().await?;
        let mut network = self.network.lock().await;
        if network.as_ref().is_some_and(|network| {
            Some(network.ip) == ip
                && network.server.is_running()
                && !network.discovery.is_finished()
        }) {
            return Ok(());
        }
        if network.take().is_some() {
            let mut inner = state.inner.lock().await;
            inner.local = None;
            inner.seen.clear();
            inner.finish(Some(OFFLINE.to_owned()));
            state.access.update(None, &inner.database.peers)?;
        }
        let Some(ip) = ip.filter(|address| valid_ip(*address)) else {
            return Ok(());
        };
        let socket = discovery_socket(ip, discovery::PORT)?;
        let server = DesktopServer::start_pairing(
            local::local_share_locations,
            ip.into(),
            Arc::clone(&state.access),
            routes(Arc::clone(state)),
        )
        .await
        .map_err(message)?;
        let invitation = Invitation::parse(&server.invitation)?;
        let card = Card {
            id: state.id.clone(),
            name: computer_name().unwrap_or_else(|| ip.to_string()),
            address: invitation.address,
            certificate: invitation.certificate,
            time: 0,
        };
        {
            let mut inner = state.inner.lock().await;
            state
                .access
                .update(Some(&card.certificate), &inner.database.peers)?;
            inner.local = Some(card.clone());
        }
        let discovery = tokio::spawn(discovery::listen(socket, card, Arc::clone(state)));
        *network = Some(Network {
            ip,
            server,
            discovery,
        });
        Ok(())
    }

    pub(crate) async fn peers(&self) -> Result<Vec<Peer>> {
        Ok(self
            .status()
            .await?
            .paired
            .into_iter()
            .map(|mut peer| {
                peer.id = format!("{PAIRED_PREFIX}{}", peer.id);
                peer
            })
            .collect())
    }

    pub(crate) async fn invitation(&self, id: &str) -> Result<Zeroizing<String>> {
        let state = self.state().await?;
        let inner = state.inner.lock().await;
        let saved = inner
            .database
            .peers
            .get(id)
            .ok_or("This Dirlume LAN computer has been forgotten.")?;
        let peer = inner.peer(id)?;
        let token = bearer(&saved.secret, &peer.certificate);
        Invitation {
            address: peer.address,
            certificate: peer.certificate,
            token,
        }
        .encode()
        .map(Zeroizing::new)
        .map_err(message)
    }

    async fn status(&self) -> Result<PairStatus> {
        let Some(state) = self.state.get() else {
            return Ok(PairStatus {
                storage_restore_required: self.storage_restore_required.load(Ordering::Acquire),
                storage_error: self
                    .storage_error
                    .try_lock()
                    .ok()
                    .and_then(|error| error.clone()),
                ..PairStatus::default()
            });
        };
        let mut inner = state.inner.lock().await;
        inner.prune();
        let paired = inner
            .database
            .peers
            .iter()
            .map(|(id, saved)| {
                let seen = inner.seen.get(id).filter(|seen| seen.online());
                Peer {
                    id: id.clone(),
                    name: seen.map_or_else(|| saved.name.clone(), |seen| seen.card.name.clone()),
                    online: seen.is_some(),
                }
            })
            .collect();
        let available = inner
            .seen
            .iter()
            .filter(|(id, seen)| seen.online() && !inner.database.peers.contains_key(*id))
            .map(|(id, seen)| Peer {
                id: id.clone(),
                name: seen.card.name.clone(),
                online: true,
            })
            .collect();
        Ok(PairStatus {
            available,
            paired,
            attempt: inner.pending.as_ref().and_then(Attempt::public),
            notice: inner.notice.clone(),
            writable: state.access.writable.load(Ordering::Acquire),
            discovering: inner.local.is_some(),
            discovery_enabled: self.discovery_enabled(&inner),
            storage_restore_required: false,
            storage_error: None,
        })
    }
}

pub(crate) fn start_discovery(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let sharing = app.state::<crate::desktop_share::DesktopShare>();
        let pairing = &sharing.pairing;
        if !pairing.discovery_available() {
            return;
        }
        let _ = pairing
            .initialize(StorageLoad::STARTUP, Database::open)
            .await;
        loop {
            if let Some(state) = pairing.state.get() {
                let enabled = pairing.discovery_enabled(&*state.inner.lock().await);
                let ip = if enabled {
                    pairing
                        .fixture_ip
                        .or_else(|| crate::desktop_share::pairing_ipv4().ok())
                } else {
                    None
                };
                let _ = pairing.network(ip).await;
            }
            tokio::select! {
                _ = pairing.discovery_changed.notified() => {}
                _ = tokio::time::sleep(Duration::from_secs(5)) => {}
            }
        }
    });
}

#[tauri::command]
pub(crate) async fn lan_pairing_status(
    sharing: TauriState<'_, crate::desktop_share::DesktopShare>,
) -> Result<PairStatus> {
    sharing.pairing.status().await
}

#[tauri::command]
pub(crate) async fn start_lan_pairing_discovery(
    sharing: TauriState<'_, crate::desktop_share::DesktopShare>,
) -> Result<()> {
    if !sharing.pairing.discovery_available() {
        return Err("LAN pairing is unavailable in this instance of Dirlume.".to_owned());
    }
    sharing
        .pairing
        .initialize(StorageLoad::Explicit, Database::open)
        .await?;
    sharing
        .pairing
        .discovery_requested
        .store(true, Ordering::Release);
    sharing.pairing.refresh_discovery();
    Ok(())
}

#[tauri::command]
pub(crate) async fn retry_lan_pairing_storage(
    sharing: TauriState<'_, crate::desktop_share::DesktopShare>,
) -> Result<()> {
    let pairing = &sharing.pairing;
    if !pairing.discovery_available() {
        return Err("LAN pairing is unavailable in this instance of Dirlume.".to_owned());
    }
    pairing
        .initialize(StorageLoad::Explicit, Database::open)
        .await?;
    pairing.refresh_discovery();
    Ok(())
}

#[tauri::command]
pub(crate) async fn list_lan_paired_peers(
    sharing: TauriState<'_, crate::desktop_share::DesktopShare>,
) -> Result<Vec<Peer>> {
    sharing.pairing.peers().await
}

#[tauri::command]
pub(crate) async fn begin_lan_pairing(
    peer: String,
    sharing: TauriState<'_, crate::desktop_share::DesktopShare>,
) -> Result<()> {
    begin_pair(Arc::clone(sharing.pairing.state().await?), peer).await
}

async fn begin_pair(state: Arc<State>, peer: String) -> Result<()> {
    let (attempt, peer, cancel) = {
        let mut inner = state.inner.lock().await;
        inner.prune();
        if inner.pending.is_some() {
            return Err(BUSY.to_owned());
        }
        if inner.local.is_none() {
            return Err(OFFLINE.to_owned());
        }
        let peer = inner.peer(&peer)?;
        let id = Uuid::new_v4();
        let cancel = CancellationToken::new();
        inner.notice = None;
        inner.pending = Some(Attempt {
            id,
            peer: peer.clone(),
            expires: Instant::now() + LIFETIME,
            direction: Direction::Outgoing {
                number: None,
                cancel: cancel.clone(),
                finishing: false,
            },
        });
        (id, peer, cancel)
    };
    tokio::spawn(async move {
        let result = tokio::select! {
            _ = cancel.cancelled() => Err(CANCELED.to_owned()),
            result = attempt_pair(&state, &peer, attempt) => result,
        };
        if result.is_err() {
            if let Ok(client) = client(&peer) {
                let _ = state
                    .send::<_, ()>(
                        &peer,
                        &client,
                        "v1/pair/cancel",
                        attempt,
                        (),
                        Duration::from_secs(5),
                    )
                    .await;
            }
        }
        let mut inner = state.inner.lock().await;
        if inner
            .pending
            .as_ref()
            .is_some_and(|pending| pending.id == attempt)
        {
            inner.finish(result.err());
        }
    });
    Ok(())
}

async fn attempt_pair(state: &State, peer: &Card, id: Uuid) -> Result<()> {
    let client = client(peer)?;
    let nonce = random()?;
    let saved = commitment(&state.id, &peer.id, id, &nonce);
    let challenge = state
        .send(
            peer,
            &client,
            "v1/pair/prepare",
            id,
            saved,
            Duration::from_secs(10),
        )
        .await?;
    {
        let mut inner = state.inner.lock().await;
        let attempt = inner.current(id, &peer.id)?;
        let Direction::Outgoing { number, .. } = &mut attempt.direction else {
            return Err(INVALID.to_owned());
        };
        *number = Some(match_number(&saved, &challenge));
    }
    let grant = state
        .send(peer, &client, "v1/pair/reveal", id, nonce, LIFETIME)
        .await?;
    {
        let mut inner = state.inner.lock().await;
        let attempt = inner.current(id, &peer.id)?;
        let Direction::Outgoing { finishing, .. } = &mut attempt.direction else {
            return Err(INVALID.to_owned());
        };
        *finishing = true;
    }
    let secret = Zeroizing::new(random()?);
    state
        .send::<_, ()>(
            peer,
            &client,
            "v1/pair/commit",
            id,
            Commit {
                grant,
                secret: *secret,
            },
            Duration::from_secs(10),
        )
        .await?;
    let mut inner = state.inner.lock().await;
    inner.save(
        &state.access,
        peer.id.clone(),
        Some(PairPeer {
            name: peer.name.clone(),
            attempt: id,
            secret: *secret,
        }),
    )
}

#[tauri::command]
pub(crate) async fn answer_lan_pairing(
    id: Uuid,
    number: u8,
    sharing: TauriState<'_, crate::desktop_share::DesktopShare>,
) -> Result<()> {
    answer_pair(sharing.pairing.state().await?, id, number).await
}

async fn answer_pair(state: &State, id: Uuid, number: u8) -> Result<()> {
    let mut inner = state.inner.lock().await;
    inner.prune();
    let attempt = inner
        .pending
        .as_mut()
        .filter(|attempt| attempt.id == id)
        .ok_or(EXPIRED)?;
    let Direction::Incoming(IncomingPhase::Choosing {
        number: expected,
        choices,
        ..
    }) = &attempt.direction
    else {
        return Err(EXPIRED.to_owned());
    };
    if !choices.contains(&number) || *expected != number {
        inner.finish(Some(REJECTED.to_owned()));
        return Ok(());
    }
    let grant = Uuid::new_v4();
    let direction = std::mem::replace(
        &mut attempt.direction,
        Direction::Incoming(IncomingPhase::Approved(grant)),
    );
    if let Direction::Incoming(IncomingPhase::Choosing { reply, .. }) = direction {
        if reply.send(Ok(grant)).is_err() {
            inner.finish(Some(EXPIRED.to_owned()));
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn cancel_lan_pairing(
    id: Uuid,
    sharing: TauriState<'_, crate::desktop_share::DesktopShare>,
) -> Result<()> {
    cancel_pair(sharing.pairing.state().await?, id).await
}

async fn cancel_pair(state: &State, id: Uuid) -> Result<()> {
    let mut inner = state.inner.lock().await;
    inner.prune();
    if let Some(attempt) = inner.pending.as_ref().filter(|attempt| attempt.id == id) {
        match &attempt.direction {
            Direction::Incoming(IncomingPhase::Approved(_))
            | Direction::Outgoing {
                finishing: true, ..
            } => return Err("Pairing is finishing.".to_owned()),
            Direction::Outgoing { cancel, .. } => cancel.cancel(),
            Direction::Incoming(_) => {}
        }
        inner.finish(Some(CANCELED.to_owned()));
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn forget_lan_pairing(
    peer: String,
    sharing: TauriState<'_, crate::desktop_share::DesktopShare>,
) -> Result<()> {
    let state = sharing.pairing.state().await?;
    let mut inner = state.inner.lock().await;
    inner.save(&state.access, peer, None)
}

#[tauri::command]
pub(crate) async fn set_lan_pairing_writable(
    writable: bool,
    sharing: TauriState<'_, crate::desktop_share::DesktopShare>,
) -> Result<()> {
    sharing.pairing.state().await?.set_writable(writable).await
}
