# vendor/unrar_sys

`unrar_sys` 0.5.8 from crates.io with one change in `build.rs`: it checks the *target*
OS instead of the build machine, links `advapi32`, and adds `shim/` so that the UnRAR
headers (`PowrProf.h`, `Wbemidl.h`) resolve when building on a case-sensitive file system. This lets the
Windows program be cross-compiled from Linux with mingw-w64. Native Windows builds are
unaffected. It is wired in through `[patch.crates-io]` in the root `Cargo.toml`.
