//! MQTT destination adapter.
//!
//! Production transport: `mqtt-publish` crate (cdylib at `../../../destinations/mqtt`).
//! Phase 4C will implement [`Destination`](crate::engine::Destination) for MQTT
//! by wrapping the existing rumqttc connection logic.
