use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::PathBuf,
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::aead;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::{random, PairPeer};
use crate::{lan_group::GroupIdentity, message, Result};

const AAD: &[u8] = b"Dirlume saved LAN pairings v1";

#[derive(Clone)]
pub(super) struct Store {
    pub(super) directory: PathBuf,
    pub(super) profile: String,
}

impl Store {
    fn data_path(&self) -> PathBuf {
        self.directory.join("lan-pairing.json.enc")
    }

    pub(super) fn has_saved_pairing(&self) -> Result<bool> {
        self.data_path().try_exists().map_err(message)
    }
}

pub(super) struct Database {
    pub(super) identity: GroupIdentity,
    pub(super) peers: BTreeMap<String, PairPeer>,
    pub(super) writable: bool,
    cipher: Option<(PathBuf, aead::LessSafeKey)>,
    _lock: Option<File>,
}

#[derive(Deserialize, Serialize)]
struct Saved<'a> {
    identity: String,
    peers: std::borrow::Cow<'a, BTreeMap<String, PairPeer>>,
    #[serde(default)]
    writable: bool,
}

impl Database {
    pub(super) fn open(store: Option<&Store>) -> Result<Self> {
        let Some(store) = store else {
            return Ok(Self {
                identity: GroupIdentity::generate()?,
                peers: BTreeMap::new(),
                writable: false,
                cipher: None,
                _lock: None,
            });
        };
        fs::create_dir_all(&store.directory).map_err(message)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(store.directory.join("lan-pairing.lock"))
            .map_err(message)?;
        lock.try_lock()
            .map_err(|_| "Dirlume LAN pairing is managed by another running Dirlume instance.")?;
        let path = store.data_path();
        let exists = path.try_exists().map_err(message)?;
        let entry = keyring::Entry::new("Dirlume LAN pairing", &store.profile).map_err(message)?;
        let encoded = match entry.get_password() {
            Ok(value) => Zeroizing::new(value),
            Err(keyring::Error::NoEntry) if !exists => {
                let secret = Zeroizing::new(random::<32>()?);
                let encoded = Zeroizing::new(URL_SAFE_NO_PAD.encode(secret.as_slice()));
                entry.set_password(&encoded).map_err(message)?;
                encoded
            }
            Err(error) => return Err(message(error)),
        };
        let key = Zeroizing::new(URL_SAFE_NO_PAD.decode(&*encoded).map_err(message)?);
        Self::open_file(path, &key, Some(lock))
    }

    pub(super) fn open_file(path: PathBuf, key: &[u8], lock: Option<File>) -> Result<Self> {
        let exists = path.try_exists().map_err(message)?;
        let key = aead::UnboundKey::new(&aead::CHACHA20_POLY1305, key)
            .map(aead::LessSafeKey::new)
            .map_err(|_| "The saved Dirlume LAN pairing key is invalid.")?;
        let (identity, peers, writable) = if exists {
            let mut bytes = Zeroizing::new(fs::read(&path).map_err(message)?);
            let (nonce, body) = bytes
                .split_at_mut_checked(aead::NONCE_LEN)
                .ok_or("The saved Dirlume LAN pairings are invalid.")?;
            let nonce = aead::Nonce::try_assume_unique_for_key(nonce)
                .map_err(|_| "The saved Dirlume LAN pairings are invalid.")?;
            let decoded = key
                .open_in_place(nonce, aead::Aad::from(AAD), body)
                .map_err(|_| "Could not decrypt the saved Dirlume LAN pairings.")?;
            let mut saved: Saved<'_> = serde_json::from_slice(decoded).map_err(message)?;
            let identity = GroupIdentity::decode(&saved.identity)
                .ok_or("The saved Dirlume LAN identity is invalid.")?;
            zeroize::Zeroize::zeroize(&mut saved.identity);
            (identity, saved.peers.into_owned(), saved.writable)
        } else {
            (GroupIdentity::generate()?, BTreeMap::new(), false)
        };
        let result = Self {
            identity,
            peers,
            writable,
            cipher: Some((path, key)),
            _lock: lock,
        };
        if !exists {
            result.save(&result.peers, result.writable)?;
        }
        Ok(result)
    }

    pub(super) fn save(&self, peers: &BTreeMap<String, PairPeer>, writable: bool) -> Result<()> {
        let Some((path, key)) = &self.cipher else {
            return Ok(());
        };
        let mut value = Saved {
            identity: self.identity.encode().to_string(),
            peers: std::borrow::Cow::Borrowed(peers),
            writable,
        };
        let body = serde_json::to_vec(&value);
        zeroize::Zeroize::zeroize(&mut value.identity);
        let mut body = Zeroizing::new(body.map_err(message)?);
        let nonce = random::<{ aead::NONCE_LEN }>()?;
        key.seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(AAD),
            &mut *body,
        )
        .map_err(|_| "Could not encrypt the Dirlume LAN pairings.")?;
        let directory = path
            .parent()
            .ok_or_else(|| io::Error::other("Invalid pairing path"))
            .map_err(message)?;
        let mut file = tempfile::NamedTempFile::new_in(directory).map_err(message)?;
        file.write_all(&nonce)
            .and_then(|()| file.write_all(&body))
            .and_then(|()| file.as_file().sync_all())
            .map_err(message)?;
        file.persist(path).map_err(message)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::Saved;

    #[test]
    fn older_pairing_records_default_to_read_only() {
        let saved: Saved<'_> =
            serde_json::from_str(r#"{"identity":"fixture","peers":{}}"#).unwrap();
        assert!(!saved.writable);
    }
}
