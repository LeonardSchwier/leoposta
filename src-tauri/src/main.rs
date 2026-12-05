#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    std::env::set_var("WEBKIT_DISABLE_GPU", "1");
    leoposta_lib::run()
}
