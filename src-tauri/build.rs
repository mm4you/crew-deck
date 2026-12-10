fn main() {
    let permissions = tauri_build::AppManifest::new().commands(&["pick_repo_folder"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(permissions))
        .expect("Unable to prepare the CrewDeck desktop build");
}
