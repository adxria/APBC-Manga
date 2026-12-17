//! cargo run --release --example ocr_cli -- image.png...
fn main() {
    for p in std::env::args().skip(1) {
        let im = image::open(&p).unwrap().to_rgba8();
        let i = apbc_core::ocr::Image::new(im.width() as usize, im.height() as usize, im.as_raw()).unwrap();
        for _ in 0..2 {
            let t = std::time::Instant::now();
            let r = apbc_core::ocr::builtin::recognize(&i).unwrap();
            println!("{{\"file\":{:?},\"ms\":{},\"r\":{}}}", p, t.elapsed().as_millis(), serde_json::to_string(&r).unwrap());
        }
    }
}
