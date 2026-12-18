# Temporary publish compatibility addon

Retains the original `publish` crate and N-API exports (formatter, buffer and
activity monitoring). The buffer and activity implementation files have been
relocated into storage and metrics and are included using explicit Rust module
paths. They remain compiled into this addon until the next migration phase
extracts N-API-independent library interfaces. This preserves one definition of
each implementation and avoids duplicate N-API registration. This transitional
crate is workspace-local, not intended for cargo publish.
