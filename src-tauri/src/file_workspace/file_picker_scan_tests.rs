#[test]
fn file_picker_seeds_from_the_current_folder() {
    use crate::infra::blocking::source_scan::body_at_indent;
    let body = body_at_indent(
        crate::infra::blocking::source_scan::file_workspace_source(),
        "pub async fn issue_file_workspace(",
    );
    assert!(
        body.contains("seed_folder_picker(")
            && body.contains("file_folder_open_path(")
            && body.contains("blocking_pick_folder")
            && !body.contains("file_folder_picker_start("),
        "issue_file_workspace must seed the folder picker: {body}"
    );
}
