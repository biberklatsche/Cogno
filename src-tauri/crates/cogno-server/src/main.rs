#[cfg(unix)]
fn main() {
    std::process::exit(cogno_server::main());
}

#[cfg(not(unix))]
fn main() {
    eprintln!("cogno-server runs on Linux.");
    std::process::exit(1);
}
