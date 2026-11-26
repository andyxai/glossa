fn main() {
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
    assert!(
        active
            .iter()
            .all(|feature| allowed.iter().any(|item| item.as_str() == Some(feature))),
        "Cargo features {active:?} are outside the {profile} platform profile"
    );
    if let Ok(requested) = std::env::var("GLOSSA_BUILD_PROFILE") {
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
