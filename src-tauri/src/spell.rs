pub fn languages(choice: &str) -> Option<Vec<&'static str>> {
    match choice {
        "de" => Some(vec!["de_DE", "de_AT", "de_CH"]),
        "en" => Some(vec!["en_US", "en_GB"]),
        "auto" => Some(Vec::new()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_choices_map_to_dictionaries() {
        assert_eq!(languages("de"), Some(vec!["de_DE", "de_AT", "de_CH"]));
        assert_eq!(languages("en"), Some(vec!["en_US", "en_GB"]));
        assert_eq!(languages("auto"), Some(vec![]));
        assert_eq!(languages("fr"), None);
        assert_eq!(languages(""), None);
        assert_eq!(languages("de_DE; rm"), None);
    }
}
