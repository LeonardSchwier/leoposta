use leoposta_core::advance;

#[test]
fn first_connection_or_reset_is_silent() {
    assert_eq!(advance(-1, 4, 4, 123), -1);
    assert_eq!(advance(7, 5, 4, 123), -1);
    assert_eq!(advance(7, 0, 0, 123), -1);
}
#[test]
fn only_new_uids_are_announced() {
    assert_eq!(advance(0, 4, 4, 1), 1);
    assert_eq!(advance(123, 4, 4, 123), -1);
    assert_eq!(advance(123, 4, 4, 3), -1);
    assert_eq!(advance(123, 4, 4, 135), 135);
    assert_eq!(advance(123, 4, 4, 1 << 32), -1);
}
