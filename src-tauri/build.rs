use std::path::Path;

/// 逐个文件声明 rerun-if-changed，不能直接写目录（移植自 dota2-game-helper2 的 build.rs）。
/// 目录形式 cargo 认不出来，会当作永远是脏的，每次 build 都重编整个 crate。
fn watch(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let p = e.path();
        if p.is_dir() {
            watch(&p);
        } else {
            println!("cargo:rerun-if-changed={}", p.display());
        }
    }
}

fn main() {
    // 前端在编译期嵌进二进制（tauri.conf.json 的 frontendDist = "../ui"），但 cargo 默认不把
    // 那个目录当依赖：只改 ui/ 不碰 Rust 时会直接跳过编译，跑出来的还是旧前端
    watch(Path::new("../ui"));
    // 一旦发出任何 rerun-if-changed，cargo 就只监视声明过的文件。tauri-build 不管 icons/，
    // 不声明的话换了图标 exe 的资源图标不会重新生成
    watch(Path::new("icons"));
    tauri_build::build()
}
