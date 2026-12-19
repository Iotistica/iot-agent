//! Destination-agnostic delivery contracts, registry and workers.
//!
//! The [`Destination`] trait defines the transport boundary every publish
//! target implements. The [`registry::DestinationRegistry`] manages
//! independently registered destination instances, each driven by an
//! async worker with bounded queues and delivery statistics.

pub mod registry;
pub mod stats;
pub mod worker;

use std::collections::HashMap;
use std::fmt;
use std::future::Future;
use std::pin::Pin;

/// Outcome of delivering a single payload to a destination.
///
/// These variants distinguish **local acceptance** (queued in the client
/// library), **confirmed delivery** (remote endpoint acknowledged), and
/// two classes of failure — allowing the engine to make informed retry
/// and buffering decisions without protocol-specific knowledge.
#[derive(Debug)]
pub enum DeliveryOutcome {
    /// Payload accepted into the local transport queue.
    /// The remote endpoint has **not** confirmed receipt.
    Accepted { bytes: u64 },

    /// Remote endpoint confirmed receipt (e.g. MQTT PUBACK, HTTP 200).
    Confirmed { bytes: u64 },

    /// Payload was sent but delivery status is unknown (fire-and-forget).
    Uncertain { bytes: u64 },

    /// Delivery failed but may succeed on retry (timeout, connection reset).
    RetryableFailure { reason: String },

    /// Delivery failed permanently (auth rejected, invalid address, schema error).
    PermanentFailure { reason: String },
}

impl DeliveryOutcome {
    pub fn is_success(&self) -> bool {
        matches!(self, Self::Accepted { .. } | Self::Confirmed { .. } | Self::Uncertain { .. })
    }

    pub fn bytes(&self) -> u64 {
        match self {
            Self::Accepted { bytes }
            | Self::Confirmed { bytes }
            | Self::Uncertain { bytes } => *bytes,
            Self::RetryableFailure { .. } | Self::PermanentFailure { .. } => 0,
        }
    }
}

/// Internal delivery metadata carried through the worker and returned
/// in [`DeliveryReport`]. Used by the engine for buffer correlation
/// without polluting transport options.
#[derive(Debug, Clone, Default)]
pub struct DeliveryMeta {
    pub delivery_id: u64,
    pub buffer_record_id: Option<i64>,
    pub lease_id: Option<String>,
}

/// A single outbound payload ready for delivery.
///
/// Protocol-agnostic: the `address` field is interpreted by each
/// destination type (MQTT topic, HTTP URL, table name, etc.), and
/// `options` carries destination-specific per-item settings.
#[derive(Debug, Clone)]
pub struct DeliveryItem {
    /// Destination-interpreted address.
    pub address: String,

    /// Pre-formatted payload bytes (JSON, compressed, binary, etc.).
    pub payload: Vec<u8>,

    /// Number of telemetry readings encoded in this payload.
    pub reading_count: u32,

    /// Destination-specific delivery options.
    ///
    /// Each destination type defines its own keys. Examples:
    /// - MQTT: `{"qos": "1"}`
    /// - InfluxDB: `{"precision": "ms"}`
    /// - HTTP: `{"content-type": "application/json"}`
    ///
    /// Empty when the destination needs no per-item options.
    pub options: HashMap<String, String>,

    /// Internal metadata for delivery tracking and buffer correlation.
    pub meta: DeliveryMeta,
}

impl DeliveryItem {
    pub fn new(address: impl Into<String>, payload: Vec<u8>, reading_count: u32) -> Self {
        Self {
            address: address.into(),
            payload,
            reading_count,
            options: HashMap::new(),
            meta: DeliveryMeta::default(),
        }
    }

    pub fn with_option(mut self, key: impl Into<String>, value: impl Into<String>) -> Self {
        self.options.insert(key.into(), value.into());
        self
    }
}

/// Observable connection state of a destination transport.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub enum ConnectionState {
    Disconnected,
    Connecting,
    Connected,
}

/// Errors from destination lifecycle operations.
#[derive(Debug)]
pub enum DestinationError {
    /// Transport could not establish a connection.
    ConnectionFailed(String),
    /// Error during an active transport operation.
    Transport(String),
    /// Destination configuration is invalid.
    Configuration(String),
    /// Destination was shut down.
    Shutdown,
}

impl fmt::Display for DestinationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ConnectionFailed(e) => write!(f, "connection failed: {e}"),
            Self::Transport(e) => write!(f, "transport error: {e}"),
            Self::Configuration(e) => write!(f, "configuration error: {e}"),
            Self::Shutdown => write!(f, "destination shut down"),
        }
    }
}

impl std::error::Error for DestinationError {}

/// Destination transport contract.
///
/// Object-safe and asynchronous: methods return boxed futures so
/// destinations can be used as `dyn Destination` behind `Arc` without
/// binding this library crate to a specific async runtime.
///
/// Takes `&self` — implementations use interior mutability for
/// connection state that changes across calls.
pub trait Destination: Send + Sync {
    /// Human-readable name for logging and diagnostics.
    fn name(&self) -> &str;

    /// Destination type identifier (e.g. "noop", "mqtt", "influxdb").
    fn destination_type(&self) -> &str;

    /// Current connection state. Must be cheap to call (no I/O).
    fn connection_state(&self) -> ConnectionState;

    /// Deliver a batch of pre-formatted payloads.
    ///
    /// Returns one [`DeliveryOutcome`] per item, in the same order.
    /// Implementations must return exactly `items.len()` outcomes.
    fn deliver<'a>(
        &'a self,
        items: &'a [DeliveryItem],
    ) -> Pin<Box<dyn Future<Output = Vec<DeliveryOutcome>> + Send + 'a>>;

    /// Establish the transport connection.
    fn connect(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>>;

    /// Gracefully close the transport connection.
    fn disconnect(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>>;
}
