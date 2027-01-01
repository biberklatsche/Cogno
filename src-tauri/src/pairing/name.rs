//! What another machine calls itself, made fit to be stored and shown. It is
//! whatever that machine sent: a name that turns the text around it, breaks
//! the line or hides characters could make a question say something else.

/// What a machine is called that does not say how it calls itself.
pub const UNNAMED_MACHINE: &str = "Unnamed machine";
/// The most characters of a name.
const MAX_CHARS: usize = 64;

/// What a machine that calls itself `wanted` is called here. Two machines
/// may be called alike - they are told apart by their ids - and the user
/// can rename either.
pub fn name_of(wanted: Option<&str>) -> String {
    let shown: String = wanted
        .unwrap_or_default()
        .chars()
        .filter(|character| !character.is_control() && !is_invisible(*character))
        .collect();
    let name: String = shown.trim().chars().take(MAX_CHARS).collect();
    match name.trim_end() {
        "" => UNNAMED_MACHINE.to_string(),
        name => name.to_string(),
    }
}

/// Characters that show nothing themselves or change the direction of the
/// text around them.
fn is_invisible(character: char) -> bool {
    matches!(
        character,
        '\u{00AD}'
            | '\u{034F}'
            | '\u{061C}'
            | '\u{115F}'..='\u{1160}'
            | '\u{17B4}'..='\u{17B5}'
            | '\u{180B}'..='\u{180F}'
            | '\u{200B}'..='\u{200F}'
            | '\u{2028}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}'
            | '\u{3164}'
            | '\u{FE00}'..='\u{FE0F}'
            | '\u{FEFF}'
            | '\u{FFA0}'
            | '\u{FFF0}'..='\u{FFFB}'
            | '\u{E0000}'..='\u{E0FFF}'
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_machine_is_called_as_it_calls_itself() {
        assert_eq!(name_of(Some(" Büro-PC 2 ")), "Büro-PC 2");
        assert_eq!(name_of(Some("李的电脑")), "李的电脑");
    }

    #[test]
    fn a_machine_without_a_name_that_shows_is_unnamed() {
        for wanted in [None, Some(""), Some("  "), Some("\u{200B}\n\u{3164}")] {
            assert_eq!(name_of(wanted), UNNAMED_MACHINE);
        }
    }

    #[test]
    fn a_name_controls_neither_a_terminal_nor_the_text_around_it() {
        assert_eq!(name_of(Some("pi\x1b[2K\r\nok\x07\u{9b}1A")), "pi[2Kok1A");
        assert_eq!(name_of(Some("a\u{202E}cod\u{2066}\u{200D}b")), "acodb");
    }

    #[test]
    fn a_long_name_is_cut() {
        assert_eq!(name_of(Some(&"ü".repeat(5000))), "ü".repeat(MAX_CHARS));
        let cut_at_a_space = format!("{} b", "a".repeat(MAX_CHARS - 1));
        assert_eq!(name_of(Some(&cut_at_a_space)), "a".repeat(MAX_CHARS - 1));
    }
}
