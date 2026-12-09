fn main() {
    println!("cargo:rerun-if-env-changed=GLOSSA_DICTIONARY_CATALOG");
    let catalog = if let Some(path) = std::env::var_os("GLOSSA_DICTIONARY_CATALOG") {
        let path = std::path::PathBuf::from(path);
        println!("cargo:rerun-if-changed={}", path.display());
        std::fs::read_to_string(path).expect("read dictionary release catalog")
    } else {
        String::from(r#"{"formatVersion":1,"packages":[]}"#)
    };
    let value: serde_json::Value =
        serde_json::from_str(&catalog).expect("dictionary release catalog");
    assert!(value["formatVersion"] == 1 && value["packages"].is_array());
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").expect("OUT_DIR"));
    std::fs::write(out.join("dictionary-catalog.json"), catalog).expect("write dictionary catalog");
    println!("cargo:rerun-if-changed=../platform-profiles.json");
    println!("cargo:rerun-if-env-changed=GLOSSA_BUILD_PROFILE");
    let profiles: serde_json::Value =
        serde_json::from_str(include_str!("../platform-profiles.json")).expect("platform profiles");
    let target = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let profile = if target == "android" || target == "ios" {
        "android"
    } else {
        "desktop"
    };
    let active: Vec<String> = std::env::vars()
        .filter_map(|(key, _)| {
            key.strip_prefix("CARGO_FEATURE_")
                .filter(|feature| *feature != "DEFAULT")
                .map(|feature| feature.to_ascii_lowercase().replace('_', "-"))
        })
        .collect();
    let allowed = profiles[profile]["cargoFeatures"]
        .as_array()
        .expect("profile cargoFeatures");
    let requested_profile = std::env::var("GLOSSA_BUILD_PROFILE");
    // The conversion binary is built separately from the desktop application bundle.
    let standalone_conversion = profile == "desktop" && requested_profile.is_err();
    assert!(
        active.iter().all(|feature| {
            allowed.iter().any(|item| item.as_str() == Some(feature))
                || (standalone_conversion && feature == "conversion-cli")
        }),
        "Cargo features {active:?} are outside the {profile} platform profile"
    );
    if let Ok(requested) = requested_profile {
        assert_eq!(
            requested, profile,
            "build profile does not match Rust target"
        );
        assert_eq!(
            active.len(),
            allowed.len(),
            "incomplete {profile} Cargo features"
        );
    }
    tauri_build::build()
}
