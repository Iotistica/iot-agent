//! Native runtime composition root, independent of Node.js.

pub mod commands;
pub mod configuration;
pub mod lifecycle;
pub mod pipeline;

/// Indicates that the workspace is scaffolded, not operational.
pub const fn implementation_status() -> &'static str {
    "scaffold"
}

#[cfg(test)]
mod tests {
    #[test]
    fn scaffold_does_not_claim_to_be_running() {
        assert_eq!(super::implementation_status(), "scaffold");
    }
}
