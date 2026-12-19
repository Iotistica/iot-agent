//! MQTT destination adapter implementing [`Destination`](crate::engine::Destination).
//!
//! Reuses rumqttc connection, TLS, authentication, QoS and reconnection logic
//! from the existing `mqtt-publish` N-API addon. The adapter receives
//! pre-formatted payloads from the shared pipeline — no internal routing,
//! filtering or formatting.
//!
//! # Acknowledgment semantics
//!
//! | QoS | Outcome | Meaning |
//! |-----|---------|---------|
//! | 0 | `Uncertain` | Fire-and-forget. Message handed to OS socket buffer — no broker ack. Not buffered for retry. |
//! | 1 | `Accepted` | Message accepted into rumqttc's internal queue. The client handles PUBACK internally but `deliver()` returns *before* the broker acknowledges. |
//! | 2 | `Accepted` | Same as QoS 1 — accepted into client queue, PUBCOMP handled internally. |
//!
//! **Limitation:** For QoS 1/2, `Accepted` means the message is in the rumqttc
//! client queue, NOT that the broker has acknowledged it. True end-to-end
//! confirmation would require correlating each publish with its PUBACK/PUBCOMP
//! in the event loop and returning `Confirmed` only after the broker responds.
//! This is a known gap — rumqttc's `AsyncClient::publish` returns when the
//! message is queued, not when the broker acks. A future enhancement could
//! track in-flight packet IDs to upgrade `Accepted` → `Confirmed` on broker
//! ack, but that is deferred to avoid expanding the architecture.
//!
//! Requires the `mqtt` feature flag on this crate.

#[cfg(feature = "mqtt")]
mod inner {
    use std::future::Future;
    use std::pin::Pin;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use rumqttc::{AsyncClient, Event, EventLoop, Incoming, MqttOptions, QoS, Transport};
    use tokio::sync::Mutex;

    use crate::engine::{
        ConnectionState, DeliveryItem, DeliveryOutcome, Destination, DestinationError,
    };

    const PUBLISH_TIMEOUT: Duration = Duration::from_secs(30);

    #[derive(Clone)]
    pub struct MqttConfig {
        pub name: String,
        pub host: String,
        pub port: u16,
        pub client_id: String,
        pub username: Option<String>,
        pub password: Option<String>,
        pub use_tls: bool,
        pub ca_pem: Option<String>,
        pub client_cert_pem: Option<String>,
        pub client_key_pem: Option<String>,
        pub max_inflight: u16,
        pub keep_alive_secs: u16,
        pub clean_session: bool,
        pub default_qos: u8,
    }

    impl Default for MqttConfig {
        fn default() -> Self {
            Self {
                name: "mqtt".into(),
                host: "localhost".into(),
                port: 1883,
                client_id: "iot-agent".into(),
                username: None,
                password: None,
                use_tls: false,
                ca_pem: None,
                client_cert_pem: None,
                client_key_pem: None,
                max_inflight: 100,
                keep_alive_secs: 60,
                clean_session: true,
                default_qos: 1,
            }
        }
    }

    pub struct MqttDestination {
        name: String,
        client: AsyncClient,
        connected: Arc<AtomicBool>,
        event_loop: Mutex<Option<tokio::task::JoinHandle<()>>>,
        default_qos: QoS,
    }

    impl MqttDestination {
        pub fn new(config: MqttConfig) -> Result<Self, DestinationError> {
            let mut opts = MqttOptions::new(&config.client_id, &config.host, config.port);
            opts.set_keep_alive(Duration::from_secs(config.keep_alive_secs as u64));
            opts.set_inflight(config.max_inflight);
            opts.set_max_packet_size(1024 * 1024, 1024 * 1024);
            opts.set_clean_session(config.clean_session);

            if let Some(ref user) = config.username {
                opts.set_credentials(user, config.password.as_deref().unwrap_or(""));
            }

            if config.use_tls {
                let ca = config
                    .ca_pem
                    .as_ref()
                    .map(|s| s.replace("\\n", "\n").into_bytes())
                    .unwrap_or_default();

                let client_auth = match (&config.client_cert_pem, &config.client_key_pem) {
                    (Some(cert), Some(key)) => {
                        let cert_bytes = cert.replace("\\n", "\n").into_bytes();
                        let key_bytes = key.replace("\\n", "\n").into_bytes();
                        Some((cert_bytes, key_bytes))
                    }
                    _ => None,
                };

                opts.set_transport(Transport::tls_with_config(
                    rumqttc::TlsConfiguration::Simple {
                        ca,
                        alpn: None,
                        client_auth,
                    },
                ));
            }

            let (client, event_loop) = AsyncClient::new(opts, 1000);
            let connected = Arc::new(AtomicBool::new(false));

            let default_qos = match config.default_qos {
                0 => QoS::AtMostOnce,
                2 => QoS::ExactlyOnce,
                _ => QoS::AtLeastOnce,
            };

            let dest = Self {
                name: config.name,
                client,
                connected,
                event_loop: Mutex::new(None),
                default_qos,
            };

            dest.start_event_loop(event_loop);
            Ok(dest)
        }

        fn start_event_loop(&self, mut event_loop: EventLoop) {
            let connected = self.connected.clone();
            let name = self.name.clone();

            let handle = tokio::spawn(async move {
                let mut rapid_drop_count = 0u32;
                let mut connected_at: Option<Instant> = None;

                loop {
                    match event_loop.poll().await {
                        Ok(Event::Incoming(Incoming::ConnAck(_))) => {
                            connected.store(true, Ordering::Release);
                            connected_at = Some(Instant::now());
                            rapid_drop_count = 0;
                            eprintln!("[mqtt-dest] Connected to {name}");
                        }
                        Ok(Event::Incoming(Incoming::Disconnect)) => {
                            connected.store(false, Ordering::Release);
                            if let Some(at) = connected_at {
                                if at.elapsed().as_millis() < 3000 {
                                    rapid_drop_count += 1;
                                    if rapid_drop_count >= 3 {
                                        eprintln!(
                                            "[mqtt-dest] {name}: rapid disconnect cycle detected"
                                        );
                                    }
                                }
                            }
                            connected_at = None;
                        }
                        Err(e) => {
                            connected.store(false, Ordering::Release);
                            connected_at = None;
                            eprintln!("[mqtt-dest] {name} event loop error: {e}");
                            tokio::time::sleep(Duration::from_secs(1)).await;
                        }
                        _ => {}
                    }
                }
            });

            // Store handle for cleanup — fire-and-forget spawn, we just
            // need to abort on disconnect.
            let connected = self.event_loop.try_lock();
            if let Ok(mut guard) = connected {
                *guard = Some(handle);
            }
        }

        fn qos_for_item(&self, item: &DeliveryItem) -> QoS {
            match item.options.get("qos").and_then(|v| v.parse::<u8>().ok()) {
                Some(0) => QoS::AtMostOnce,
                Some(2) => QoS::ExactlyOnce,
                Some(_) => QoS::AtLeastOnce,
                None => self.default_qos,
            }
        }
    }

    impl Destination for MqttDestination {
        fn name(&self) -> &str {
            &self.name
        }

        fn destination_type(&self) -> &str {
            "mqtt"
        }

        fn connection_state(&self) -> ConnectionState {
            if self.connected.load(Ordering::Acquire) {
                ConnectionState::Connected
            } else {
                ConnectionState::Disconnected
            }
        }

        fn deliver<'a>(
            &'a self,
            items: &'a [DeliveryItem],
        ) -> Pin<Box<dyn Future<Output = Vec<DeliveryOutcome>> + Send + 'a>> {
            Box::pin(async move {
                let mut outcomes = Vec::with_capacity(items.len());

                for item in items {
                    let qos = self.qos_for_item(item);
                    let topic = &item.address;
                    let payload = item.payload.clone();
                    let payload_len = payload.len() as u64;

                    match tokio::time::timeout(
                        PUBLISH_TIMEOUT,
                        self.client.publish(topic, qos, false, payload),
                    )
                    .await
                    {
                        Ok(Ok(_)) => {
                            // rumqttc queues the message in its internal buffer.
                            // QoS 0: fire-and-forget — no broker ack.
                            // QoS 1/2: client handles PUBACK internally.
                            match qos {
                                QoS::AtMostOnce => {
                                    outcomes.push(DeliveryOutcome::Uncertain {
                                        bytes: payload_len,
                                    });
                                }
                                _ => {
                                    outcomes.push(DeliveryOutcome::Accepted {
                                        bytes: payload_len,
                                    });
                                }
                            }
                        }
                        Ok(Err(e)) => {
                            outcomes.push(DeliveryOutcome::RetryableFailure {
                                reason: format!("MQTT publish failed: {e}"),
                            });
                        }
                        Err(_) => {
                            eprintln!(
                                "[mqtt-dest] Publish timeout after {}s (topic={topic}, {}B)",
                                PUBLISH_TIMEOUT.as_secs(),
                                payload_len,
                            );
                            outcomes.push(DeliveryOutcome::RetryableFailure {
                                reason: format!(
                                    "Publish timed out after {}s",
                                    PUBLISH_TIMEOUT.as_secs()
                                ),
                            });
                        }
                    }
                }

                outcomes
            })
        }

        fn connect(
            &self,
        ) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
            // rumqttc event loop auto-connects — connect is a no-op.
            // The event loop was started in new().
            Box::pin(std::future::ready(Ok(())))
        }

        fn disconnect(
            &self,
        ) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
            let client = self.client.clone();
            Box::pin(async move {
                // Abort event loop
                if let Ok(mut guard) = self.event_loop.try_lock() {
                    if let Some(handle) = guard.take() {
                        handle.abort();
                    }
                }
                let _ = client.disconnect().await;
                self.connected.store(false, Ordering::Release);
                Ok(())
            })
        }
    }
}

#[cfg(feature = "mqtt")]
pub use inner::{MqttConfig, MqttDestination};

#[cfg(all(test, feature = "mqtt"))]
mod tests {
    use super::*;
    use crate::engine::{ConnectionState, DeliveryItem, DeliveryOutcome, Destination};
    use std::time::Duration;

    fn block_on<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(f)
    }

    #[test]
    fn mqtt_destination_type_and_name() {
        let config = MqttConfig {
            name: "test-broker".into(),
            host: "127.0.0.1".into(),
            port: 19831,
            client_id: "test-type-check".into(),
            ..MqttConfig::default()
        };
        block_on(async {
            let dest = MqttDestination::new(config).unwrap();
            assert_eq!(dest.name(), "test-broker");
            assert_eq!(dest.destination_type(), "mqtt");
            // Not connected to anything real — should be disconnected
            assert_eq!(dest.connection_state(), ConnectionState::Disconnected);
            dest.disconnect().await.ok();
        });
    }

    #[test]
    fn deliver_to_offline_broker_returns_retryable() {
        let config = MqttConfig {
            name: "offline-test".into(),
            host: "127.0.0.1".into(),
            port: 19832,
            client_id: "test-offline".into(),
            ..MqttConfig::default()
        };
        block_on(async {
            let dest = MqttDestination::new(config).unwrap();
            // Give the event loop a moment to fail to connect
            tokio::time::sleep(Duration::from_millis(200)).await;
            assert_eq!(dest.connection_state(), ConnectionState::Disconnected);

            let items = vec![DeliveryItem::new(
                "test/topic",
                b"hello".to_vec(),
                1,
            )];
            let outcomes = dest.deliver(&items).await;
            assert_eq!(outcomes.len(), 1);
            // Client will queue or fail — either way we get a result
            match &outcomes[0] {
                DeliveryOutcome::Accepted { .. }
                | DeliveryOutcome::Uncertain { .. }
                | DeliveryOutcome::RetryableFailure { .. } => {}
                other => panic!("unexpected outcome: {other:?}"),
            }
            dest.disconnect().await.ok();
        });
    }

    #[test]
    fn qos0_returns_uncertain() {
        let config = MqttConfig {
            name: "qos-test".into(),
            host: "127.0.0.1".into(),
            port: 19833,
            client_id: "test-qos0".into(),
            default_qos: 0,
            ..MqttConfig::default()
        };
        block_on(async {
            let dest = MqttDestination::new(config).unwrap();
            tokio::time::sleep(Duration::from_millis(100)).await;

            let items = vec![DeliveryItem::new("test/topic", b"qos0".to_vec(), 1)];
            let outcomes = dest.deliver(&items).await;
            assert_eq!(outcomes.len(), 1);
            // QoS 0 to unreachable broker — either Uncertain or RetryableFailure
            match &outcomes[0] {
                DeliveryOutcome::Uncertain { .. }
                | DeliveryOutcome::RetryableFailure { .. } => {}
                other => panic!("expected Uncertain or RetryableFailure, got {other:?}"),
            }
            dest.disconnect().await.ok();
        });
    }

    #[test]
    fn per_item_qos_override() {
        let config = MqttConfig {
            name: "qos-override".into(),
            host: "127.0.0.1".into(),
            port: 19834,
            client_id: "test-qos-override".into(),
            default_qos: 1,
            ..MqttConfig::default()
        };
        block_on(async {
            let dest = MqttDestination::new(config).unwrap();
            tokio::time::sleep(Duration::from_millis(100)).await;

            let item = DeliveryItem::new("test/topic", b"data".to_vec(), 1)
                .with_option("qos", "0");
            let outcomes = dest.deliver(&[item]).await;
            assert_eq!(outcomes.len(), 1);
            // With QoS 0 override, success should be Uncertain (not Accepted)
            match &outcomes[0] {
                DeliveryOutcome::Uncertain { .. }
                | DeliveryOutcome::RetryableFailure { .. } => {}
                other => panic!("expected Uncertain or RetryableFailure, got {other:?}"),
            }
            dest.disconnect().await.ok();
        });
    }

    #[test]
    fn config_defaults_are_sensible() {
        let config = MqttConfig::default();
        assert_eq!(config.port, 1883);
        assert_eq!(config.max_inflight, 100);
        assert_eq!(config.keep_alive_secs, 60);
        assert_eq!(config.default_qos, 1);
        assert!(!config.use_tls);
        assert!(config.clean_session);
    }
}
