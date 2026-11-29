use unicode_normalization::UnicodeNormalization;
use wana_kana::ConvertJapanese;

pub(super) fn contains_kana(text: &str) -> bool {
    text.chars().any(|c| matches!(c, '\u{3041}'..='\u{3096}' | '\u{30a1}'..='\u{30fa}' | '\u{ff66}'..='\u{ff9d}'))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Script {
    Kana,
    Hangul,
    Han,
    Other,
}

fn script(c: char, japanese: bool) -> Script {
    match c {
        '\u{3041}'..='\u{309f}'
        | '\u{30a1}'..='\u{30fa}'
        | '\u{30fc}'..='\u{30ff}'
        | '\u{ff66}'..='\u{ff9f}' => Script::Kana,
        '\u{1100}'..='\u{11ff}' | '\u{3131}'..='\u{318e}' | '\u{ac00}'..='\u{d7a3}' => {
            Script::Hangul
        }
        '\u{3400}'..='\u{4dbf}'
        | '\u{4e00}'..='\u{9fff}'
        | '\u{f900}'..='\u{faff}'
        | '\u{20000}'..='\u{3134f}'
            if !japanese =>
        {
            Script::Han
        }
        _ => Script::Other,
    }
}

fn append(output: &mut String, run: &str, script: Script) {
    match script {
        Script::Kana => output.push_str(&run.nfkc().collect::<String>().to_romaji()),
        Script::Hangul => {
            for c in run.nfc() {
                match deunicode::deunicode_char(c) {
                    Some(value) if !value.trim().is_empty() => output.push_str(value.trim_end()),
                    _ => output.push(c),
                }
            }
        }
        Script::Han => {
            for (index, c) in run.chars().enumerate() {
                if index != 0 {
                    output.push(' ');
                }
                match deunicode::deunicode_char(c) {
                    Some(value) if !value.trim().is_empty() => {
                        output.push_str(&value.trim().to_ascii_lowercase())
                    }
                    _ => output.push(c),
                }
            }
        }
        Script::Other => output.push_str(run),
    }
}

pub(super) fn romanize(text: &str, japanese: bool) -> Option<String> {
    let mut output = String::with_capacity(text.len());
    let mut start = 0;
    let mut current = Script::Other;
    for (index, c) in text.char_indices() {
        let next = script(c, japanese);
        if next != current {
            append(&mut output, &text[start..index], current);
            current = next;
            start = index;
        }
    }
    append(&mut output, &text[start..], current);
    (output != text).then_some(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_kana_hangul_and_han_without_removing_unrelated_text() {
        assert_eq!(
            romanize("안녕하세요, déjà!", false).as_deref(),
            Some("annyeonghaseyo, déjà!")
        );
        assert_eq!(
            romanize("你好世界！", false).as_deref(),
            Some("ni hao shi jie！")
        );
        assert_eq!(
            romanize("がっこう / スーパー", true).as_deref(),
            Some("gakkou / suupaa")
        );
        assert_eq!(romanize("ｽｰﾊﾟｰ", true).as_deref(), Some("suupaa"));
        assert_eq!(
            romanize("私は学生です", true).as_deref(),
            Some("私ha学生desu")
        );
        assert_eq!(romanize("世界", true), None);
        assert_eq!(romanize("English, café 🎵", false), None);
    }
}
