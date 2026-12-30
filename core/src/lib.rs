pub fn advance(previous: i64, validity: i64, old_validity: i64, latest: i64) -> i64 {
    let valid = 1..=i64::from(u32::MAX);
    if valid.contains(&validity)
        && validity == old_validity
        && previous >= 0
        && latest > previous
        && valid.contains(&latest)
    {
        latest
    } else {
        -1
    }
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_org_schwier_leoposta_Cursor_advance(
    _env: *mut std::ffi::c_void,
    _receiver: *mut std::ffi::c_void,
    previous: i64,
    validity: i64,
    old_validity: i64,
    latest: i64,
) -> i64 {
    advance(previous, validity, old_validity, latest)
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn next_uid(previous: i64, validity: i64, old_validity: i64, latest: i64) -> i64 {
    advance(previous, validity, old_validity, latest)
}
