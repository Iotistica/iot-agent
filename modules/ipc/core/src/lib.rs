use crossbeam_channel::Sender;
use std::time::Instant;

pub enum WriteMsg {
    Data(Vec<u8>, Instant),
    Batch(Vec<u8>, Instant),
    Stop,
}

/// Cloneable handle for sending batches into an IPC server's write channel.
#[derive(Clone)]
pub struct BatchSender {
    tx: Sender<WriteMsg>,
}

impl BatchSender {
    pub fn new(tx: Sender<WriteMsg>) -> Self {
        Self { tx }
    }

    pub fn send_batch(&self, data: Vec<u8>) -> bool {
        self.tx.try_send(WriteMsg::Batch(data, Instant::now())).is_ok()
    }
}
