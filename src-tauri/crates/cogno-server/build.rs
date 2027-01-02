//! Embeds the shell integration: the scripts, their version and where each
//! goes have one source, `integration.json` beside the scripts, which the
//! app reads too (ARCHITECTURE.md 2.7.4).

use std::fmt::Write;
use std::path::Path;

/// The shells a server offers (`shell::pick`): the files of the others
/// stay out.
const DIRECTORIES: [&str; 2] = ["bash/", "zsh/"];

fn main() {
    let shells = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../src/core/session/shells");
    let manifest = shells.join("integration.json");
    println!("cargo:rerun-if-changed={}", manifest.display());
    let content = std::fs::read_to_string(&manifest).expect("integration.json is read");
    let content: serde_json::Value = serde_json::from_str(&content).expect("it is JSON");
    let text = |value: &serde_json::Value| value.as_str().expect("a text").to_string();

    let mut code = format!(
        "pub const VERSION: &str = {:?};\n",
        text(&content["version"])
    );
    code.push_str("pub const FILES: &[(&str, &str)] = &[\n");
    for file in content["files"].as_array().expect("the files") {
        let path = text(&file["path"]);
        if !DIRECTORIES
            .iter()
            .any(|directory| path.starts_with(directory))
        {
            continue;
        }
        let source = shells.join(text(&file["source"]));
        let source = source.canonicalize().expect("the script is there");
        println!("cargo:rerun-if-changed={}", source.display());
        writeln!(code, "    ({path:?}, include_str!({source:?})),").unwrap();
    }
    code.push_str("];\n");
    let out = Path::new(&std::env::var("OUT_DIR").unwrap()).join("integration.rs");
    std::fs::write(out, code).unwrap();
}
