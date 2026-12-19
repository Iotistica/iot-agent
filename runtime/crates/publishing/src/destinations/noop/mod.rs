//! No-op destination: confirms delivery of every item without side effects.
//!
//! Used for controlled testing, dry-run subscriptions, and as the
//! reference implementation of the [`Destination`] trait contract.

use crate::engine::{
    ConnectionState, DeliveryItem, DeliveryOutcome, Destination, DestinationError,
};
use std::future::Future;
use std::pin::Pin;

/// A destination that discards all payloads and always reports success.
///
/// Always connected, always confirms. Useful as a baseline destination
/// for testing the routing and formatting layers in isolation, and as
/// the first implementation validating the [`Destination`] trait design.
pub struct NoopDestination {
    name: String,
}

impl NoopDestination {
    pub fn new(name: impl Into<String>) -> Self {
        Self { name: name.into() }
    }
}

impl Destination for NoopDestination {
    fn name(&self) -> &str {
        &self.name
    }

    fn destination_type(&self) -> &str {
        "noop"
    }

    fn connection_state(&self) -> ConnectionState {
        ConnectionState::Connected
    }

    fn deliver<'a>(
        &'a self,
        items: &'a [DeliveryItem],
    ) -> Pin<Box<dyn Future<Output = Vec<DeliveryOutcome>> + Send + 'a>> {
        Box::pin(std::future::ready(
            items
                .iter()
                .map(|item| DeliveryOutcome::Confirmed {
                    bytes: item.payload.len() as u64,
                })
                .collect(),
        ))
    }

    fn connect(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(std::future::ready(Ok(())))
    }

    fn disconnect(
        &self,
    ) -> Pin<Box<dyn Future<Output = Result<(), DestinationError>> + Send + '_>> {
        Box::pin(std::future::ready(Ok(())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block_on<F: Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap()
            .block_on(f)
    }

    #[test]
    fn always_connected() {
        let dest = NoopDestination::new("test-noop");
        assert_eq!(dest.connection_state(), ConnectionState::Connected);
    }

    #[test]
    fn name_and_type() {
        let dest = NoopDestination::new("my-noop");
        assert_eq!(dest.name(), "my-noop");
        assert_eq!(dest.destination_type(), "noop");
    }

    #[test]
    fn connect_disconnect_are_noop() {
        let dest = NoopDestination::new("test");
        block_on(async {
            dest.connect().await.unwrap();
            assert_eq!(dest.connection_state(), ConnectionState::Connected);
            dest.disconnect().await.unwrap();
            assert_eq!(dest.connection_state(), ConnectionState::Connected);
        });
    }

    #[test]
    fn deliver_empty_batch() {
        let dest = NoopDestination::new("test");
        let results = block_on(dest.deliver(&[]));
        assert!(results.is_empty());
    }

    #[test]
    fn deliver_confirms_each_item() {
        let dest = NoopDestination::new("test");
        let items = vec![
            DeliveryItem::new("addr/a", vec![1, 2, 3], 10),
            DeliveryItem::new("addr/b", vec![4, 5, 6, 7], 20),
        ];
        let results = block_on(dest.deliver(&items));
        assert_eq!(results.len(), 2);
        assert!(matches!(results[0], DeliveryOutcome::Confirmed { bytes: 3 }));
        assert!(matches!(results[1], DeliveryOutcome::Confirmed { bytes: 4 }));
    }

    #[test]
    fn deliver_reports_correct_byte_count() {
        let dest = NoopDestination::new("test");
        let payload = vec![0u8; 1024];
        let items = vec![DeliveryItem::new("topic", payload, 50)];
        let results = block_on(dest.deliver(&items));
        assert_eq!(results[0].bytes(), 1024);
    }
}
