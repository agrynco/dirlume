use std::path::Path;

use super::*;

fn computer(path: &Path, key: &[u8; 32]) -> Pairing {
    let mut pairing = Pairing::new(String::new(), None);
    let state = State::new(Database::open_file(path.to_path_buf(), key, None).unwrap()).unwrap();
    pairing.state = OnceCell::new_with(Some(Arc::new(state)));
    pairing
}

#[tokio::test]
async fn saved_pairing_is_opened_once_until_an_explicit_retry() {
    check_storage_restore(StorageLoad::Saved).await;
}

#[tokio::test]
async fn macos_startup_defers_credential_access_until_settings() {
    check_storage_restore(StorageLoad::DeferSaved).await;
}

async fn check_storage_restore(startup_load: StorageLoad) {
    use std::sync::atomic::AtomicUsize;

    let fixture = tempfile::tempdir().unwrap();
    let pairing = Pairing::new("fixture".to_owned(), Some(fixture.path().to_path_buf()));
    let key = [39; 32];
    let path = fixture.path().join("lan-pairing.json.enc");
    let opens = Arc::new(AtomicUsize::new(0));
    let denied = || {
        let opens = Arc::clone(&opens);
        move |_: Option<&Store>| {
            opens.fetch_add(1, Ordering::Relaxed);
            Err("Credential access denied.".to_owned())
        }
    };
    pairing.initialize(startup_load, denied()).await.unwrap();
    assert_eq!(opens.load(Ordering::Relaxed), 0);
    assert!(pairing.status().await.unwrap().storage_error.is_none());
    assert!(!path.exists());

    let database = Database::open_file(path.clone(), &key, None).unwrap();
    let peers = BTreeMap::from([(
        "fixture-peer".to_owned(),
        PairPeer {
            name: "Saved workstation".to_owned(),
            attempt: Uuid::new_v4(),
            secret: [17; 32],
        },
    )]);
    database.save(&peers, true).unwrap();
    let saved = std::fs::read(&path).unwrap();

    let startup = pairing.initialize(startup_load, denied()).await;
    if startup_load == StorageLoad::DeferSaved {
        startup.unwrap();
        assert_eq!(opens.load(Ordering::Relaxed), 0);
        assert!(pairing.status().await.unwrap().storage_restore_required);
        assert!(pairing
            .initialize(StorageLoad::Explicit, denied())
            .await
            .is_err());
    } else {
        assert!(startup.is_err());
    }
    assert!(pairing.initialize(startup_load, denied()).await.is_err());
    for _ in 0..3 {
        let status = pairing.status().await.unwrap();
        assert_eq!(
            status.storage_error.as_deref(),
            Some("Credential access denied.")
        );
        assert!(!status.discovery_enabled && status.paired.is_empty());
        assert!(pairing.peers().await.unwrap().is_empty());
    }
    assert_eq!(opens.load(Ordering::Relaxed), 1);
    assert_eq!(std::fs::read(&path).unwrap(), saved);

    let restored = path.clone();
    pairing
        .initialize(StorageLoad::Explicit, move |_| {
            Database::open_file(restored, &key, None)
        })
        .await
        .unwrap();
    let status = pairing.status().await.unwrap();
    assert!(status.storage_error.is_none() && status.discovery_enabled && status.writable);
    assert!(!status.storage_restore_required);
    assert_eq!(status.paired.len(), 1);
    assert_eq!(status.paired[0].name, "Saved workstation");
    assert_eq!(std::fs::read(path).unwrap(), saved);
}

async fn poll<T>(computer: &Pairing, accept: impl Fn(PairStatus) -> Option<T>) -> T {
    tokio::time::timeout(Duration::from_secs(12), async {
        loop {
            if let Some(value) = accept(computer.status().await.unwrap()) {
                break value;
            }
            tokio::time::sleep(Duration::from_millis(60)).await;
        }
    })
    .await
    .unwrap()
}

async fn handshake(sender: &Pairing, receiver: &Pairing) -> (PairAttempt, PairAttempt) {
    let target = receiver.state().await.unwrap().id.clone();
    begin_pair(Arc::clone(sender.state().await.unwrap()), target)
        .await
        .unwrap();
    let outgoing = poll(sender, |status| {
        status.attempt.filter(|attempt| attempt.number.is_some())
    })
    .await;
    let incoming = poll(receiver, |status| {
        status.attempt.filter(|attempt| attempt.choices.is_some())
    })
    .await;
    assert_eq!(outgoing.id, incoming.id);
    assert!(outgoing.choices.is_none());
    assert!(incoming.number.is_none());
    let number = outgoing.number.unwrap();
    let choices = incoming.choices.as_ref().unwrap();
    assert_eq!(
        choices.iter().filter(|choice| **choice == number).count(),
        1
    );
    assert_eq!(
        choices
            .iter()
            .collect::<std::collections::BTreeSet<_>>()
            .len(),
        4
    );
    assert!(choices.iter().all(|choice| (10..100).contains(choice)));
    (outgoing, incoming)
}

async fn drives(receiving: &Card, token: &str) -> reqwest::Response {
    client(receiving)
        .unwrap()
        .post(receiving.address.join("v1/drives").unwrap())
        .bearer_auth(token)
        .send()
        .await
        .unwrap()
}

async fn check_drives(sender: &Pairing, receiver: &Pairing) {
    let remote = receiver.state().await.unwrap();
    let card = remote.inner.lock().await.local.clone().unwrap();
    let invitation = sender.invitation(&card.id).await.unwrap();
    let invitation = Invitation::parse(&invitation).unwrap();
    let response = drives(&card, &invitation.token).await;
    assert_eq!(response.status(), reqwest::StatusCode::OK);
}

#[tokio::test]
async fn saved_direct_pairing_permissions_match_the_reopened_share() {
    let fixture = tempfile::tempdir().unwrap();
    let database = fixture.path().join("pairing.enc");
    let share = fixture.path().join("shared");
    std::fs::create_dir(&share).unwrap();
    let key = [39; 32];
    let secret = [17; 32];
    let new_state =
        || State::new(Database::open_file(database.clone(), &key, None).unwrap()).unwrap();
    let initial = new_state();
    assert!(!initial.access.writable.load(Ordering::Acquire));
    initial
        .inner
        .lock()
        .await
        .save(
            &initial.access,
            "fixture-peer".into(),
            Some(PairPeer {
                name: "Fixture peer".into(),
                attempt: Uuid::new_v4(),
                secret,
            }),
        )
        .unwrap();
    for (writable, folder) in [(true, "created"), (false, "denied")] {
        new_state().set_writable(writable).await.unwrap();
        let restored = new_state();
        assert_eq!(restored.access.writable.load(Ordering::Acquire), writable);
        let directory = share.clone();
        let mut server = DesktopServer::start_pairing(
            move || {
                vec![crate::local::SharedLocation {
                    label: "Fixture".into(),
                    path: directory.clone(),
                    user_folder: true,
                }]
            },
            Ipv4Addr::LOCALHOST.into(),
            Arc::clone(&restored.access),
            Router::new(),
        )
        .await
        .unwrap();
        let invitation = Invitation::parse(&server.invitation).unwrap();
        restored
            .access
            .update(
                Some(&invitation.certificate),
                &restored.inner.lock().await.database.peers,
            )
            .unwrap();
        let token = bearer(&secret, &invitation.certificate);
        let card = Card {
            id: restored.id.clone(),
            name: "Fixture".into(),
            address: invitation.address,
            certificate: invitation.certificate,
            time: now(),
        };
        assert_eq!(
            drives(&card, &token).await.status(),
            reqwest::StatusCode::OK
        );
        let result: Result<()> = client(&card)
            .unwrap()
            .post(card.address.join("v1/lan/change").unwrap())
            .bearer_auth(token)
            .json(&crate::protocol::LanChangeRequest {
                segments: vec!["Fixture".into(), folder.into()],
                change: crate::protocol::LanChange::Folder,
            })
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(result.is_ok(), writable);
        assert_eq!(share.join(folder).is_dir(), writable);
        server.stop().await.unwrap();
    }
}

#[tokio::test]
async fn discovers_pairs_and_restores_both_ends_without_reusing_an_approval() {
    let _network = crate::lan_group::DISCOVERY_TEST_LOCK.lock().await;
    let a_dir = tempfile::tempdir().unwrap();
    let b_dir = tempfile::tempdir().unwrap();
    let a_path = a_dir.path().join("pairing");
    let b_path = b_dir.path().join("pairing");
    let a_key = [17; 32];
    let b_key = [23; 32];
    let mut a = computer(&a_path, &a_key);
    let mut b = computer(&b_path, &b_key);
    let ip = Some(Ipv4Addr::LOCALHOST);
    a.network(ip).await.unwrap();
    b.network(ip).await.unwrap();
    let aid = a.state().await.unwrap().id.clone();
    let bid = b.state().await.unwrap().id.clone();
    poll(&a, |status| {
        (status.available.len() == 1 && status.available[0].id == bid).then_some(())
    })
    .await;
    poll(&b, |status| {
        (status.available.len() == 1 && status.available[0].id == aid).then_some(())
    })
    .await;
    let b_card = b
        .state()
        .await
        .unwrap()
        .inner
        .lock()
        .await
        .local
        .clone()
        .unwrap();
    let unauthorized = drives(&b_card, "unpaired").await;
    assert_eq!(unauthorized.status(), reqwest::StatusCode::UNAUTHORIZED);

    let (outgoing, incoming) = handshake(&a, &b).await;
    let wrong = incoming
        .choices
        .unwrap()
        .into_iter()
        .find(|choice| Some(*choice) != outgoing.number)
        .unwrap();
    answer_pair(b.state().await.unwrap(), incoming.id, wrong)
        .await
        .unwrap();
    let rejected = poll(&a, |status| {
        status.notice.filter(|notice| notice.id == outgoing.id)
    })
    .await;
    assert_eq!(rejected.error.as_deref(), Some(REJECTED));
    assert!(a.invitation(&bid).await.is_err() && b.invitation(&aid).await.is_err());
    assert!(answer_pair(
        b.state().await.unwrap(),
        incoming.id,
        outgoing.number.unwrap()
    )
    .await
    .is_err());
    tokio::time::sleep(Duration::from_secs(5)).await;

    let (outgoing, incoming) = handshake(&a, &b).await;
    cancel_pair(a.state().await.unwrap(), outgoing.id)
        .await
        .unwrap();
    let canceled = poll(&b, |status| {
        status.notice.filter(|notice| notice.id == incoming.id)
    })
    .await;
    assert_eq!(canceled.error.as_deref(), Some(CANCELED));
    assert!(answer_pair(
        b.state().await.unwrap(),
        incoming.id,
        outgoing.number.unwrap()
    )
    .await
    .is_err());
    tokio::time::sleep(Duration::from_secs(5)).await;

    let (outgoing, incoming) = handshake(&a, &b).await;
    let receiver = b.state().await.unwrap();
    receiver
        .inner
        .lock()
        .await
        .pending
        .as_mut()
        .unwrap()
        .expires = Instant::now();
    assert!(answer_pair(receiver, incoming.id, outgoing.number.unwrap())
        .await
        .is_err());
    let expired = poll(&a, |status| {
        status.notice.filter(|notice| notice.id == outgoing.id)
    })
    .await;
    assert_eq!(expired.error.as_deref(), Some(EXPIRED));
    assert!(a.invitation(&bid).await.is_err() && b.invitation(&aid).await.is_err());
    tokio::time::sleep(Duration::from_secs(5)).await;

    let (outgoing, incoming) = handshake(&a, &b).await;
    answer_pair(
        b.state().await.unwrap(),
        incoming.id,
        outgoing.number.unwrap(),
    )
    .await
    .unwrap();
    poll(&a, |status| (status.paired.len() == 1).then_some(())).await;
    poll(&b, |status| (status.paired.len() == 1).then_some(())).await;
    assert!(!a.status().await.unwrap().writable && !b.status().await.unwrap().writable);
    check_drives(&a, &b).await;
    check_drives(&b, &a).await;

    b.network(None).await.unwrap();
    let restore = async {
        tokio::time::sleep(Duration::from_millis(350)).await;
        b.network(ip).await.unwrap();
    };
    let (reconnected, ()) = tokio::join!(
        crate::desktop::reconnect_lan_drives(|| a.invitation(&bid)),
        restore
    );
    assert!(!reconnected.unwrap().is_empty());
    assert_eq!(a.status().await.unwrap().paired[0].id, bid);
    assert!(!b.status().await.unwrap().writable);

    a.network(None).await.unwrap();
    drop(a);
    a = computer(&a_path, &a_key);
    let offline = &a.status().await.unwrap().paired[0];
    assert_eq!(offline.id, bid);
    assert!(!offline.online);
    a.network(ip).await.unwrap();
    poll(&a, |status| status.paired[0].online.then_some(())).await;
    poll(&b, |status| status.paired[0].online.then_some(())).await;

    b.network(None).await.unwrap();
    drop(b);
    b = computer(&b_path, &b_key);
    assert_eq!(b.status().await.unwrap().paired[0].id, aid);
    b.network(ip).await.unwrap();
    poll(&b, |status| status.paired[0].online.then_some(())).await;
    tokio::time::timeout(Duration::from_secs(12), async {
        loop {
            let actual = a.invitation(&bid).await.unwrap();
            let actual = Invitation::parse(&actual).unwrap();
            let new_address = b
                .state()
                .await
                .unwrap()
                .inner
                .lock()
                .await
                .local
                .as_ref()
                .unwrap()
                .address
                .clone();
            if actual.address == new_address {
                break;
            }
            tokio::time::sleep(Duration::from_millis(70)).await;
        }
    })
    .await
    .unwrap();
    check_drives(&a, &b).await;
    check_drives(&b, &a).await;
    let invitation = Invitation::parse(&a.invitation(&bid).await.unwrap()).unwrap();
    let state = b.state().await.unwrap();
    let mut inner = state.inner.lock().await;
    let current = inner.local.clone().unwrap();
    inner.save(&state.access, aid, None).unwrap();
    drop(inner);
    assert_eq!(
        drives(&current, &invitation.token).await.status(),
        reqwest::StatusCode::UNAUTHORIZED
    );
}
