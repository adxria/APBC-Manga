//! Timing of opening a book and reading all its pages.
fn main() {
    for p in std::env::args().skip(1) {
        let lib = apbc_core::book::Library::default();
        let t = std::time::Instant::now();
        let i = match lib.open(std::path::Path::new(&p)) {
            Ok(i) => i,
            Err(e) => {
                println!("{p}: {e}");
                continue;
            }
        };
        let open = t.elapsed().as_millis();
        if i.kind == "pdf" { println!("{p}: pdf {} bytes", i.bytes); continue; }
        let b = lib.get(i.id).unwrap();
        b.page(0).unwrap();
        let first = t.elapsed().as_millis();
        let sum: usize = (0..i.pages.len()).map(|n| b.page(n).unwrap().len()).sum();
        println!("{p}: {} pages, open {open} ms, first page {first} ms, all {} ms, {sum} bytes, {:?}", i.pages.len(), t.elapsed().as_millis(), b.sizes().sizes[0]);
    }
}
