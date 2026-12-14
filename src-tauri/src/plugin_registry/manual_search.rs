//! Deterministic metadata-only ranking shared by manual and Pi tool catalogs.
use crate::plugin_registry::directory_metadata::normalize;
use pinyin::ToPinyin;

pub(crate) fn normalize_query(query: &str) -> String {
    normalize(query)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn pinyin_initials(label: &str) -> (String, String) {
    let mut han = String::new();
    let mut mixed = String::new();
    let mut inside_ascii_word = false;
    for character in label.chars() {
        if let Some(pronunciation) = character.to_pinyin() {
            let initial = pronunciation.first_letter();
            han.push_str(initial);
            mixed.push_str(initial);
        } else if character.is_ascii_alphabetic() && !inside_ascii_word {
            mixed.push(character);
        }
        inside_ascii_word = character.is_ascii_alphabetic();
    }
    (han, mixed)
}

pub(crate) fn relevance(
    terms: &[String],
    capability_id: &str,
    title: &str,
    aliases: &[&str],
    description: &str,
    source: &str,
) -> Option<u16> {
    if terms.is_empty() {
        return Some(0);
    }
    let primary = [normalize(capability_id), normalize(title)];
    if primary.iter().any(|label| {
        label
            .split_whitespace()
            .eq(terms.iter().map(String::as_str))
    }) {
        return Some(0);
    }
    let aliases: Vec<_> = aliases.iter().map(|alias| normalize(alias)).collect();
    let description = normalize(description);
    let source = normalize(source);
    let mut initials = None;
    terms.iter().try_fold(0_u16, |total, term| {
        let score = |value: &String| {
            if value == term {
                Some(1)
            } else if value.starts_with(term) {
                Some(3)
            } else if value.contains(term) {
                Some(6)
            } else {
                None
            }
        };
        let direct = primary
            .iter()
            .filter_map(score)
            .chain(
                aliases
                    .iter()
                    .filter_map(|alias| score(alias).map(|rank| rank + 1)),
            )
            .min()
            .or_else(|| description.contains(term).then_some(9))
            .or_else(|| source.contains(term).then_some(10));
        let phonetic = if direct.is_none_or(|rank| rank > 4)
            && term.len() >= 2
            && term.bytes().all(|byte| byte.is_ascii_alphabetic())
        {
            initials
                .get_or_insert_with(|| {
                    std::iter::once(&primary[1])
                        .chain(&aliases)
                        .filter(|label| !label.is_ascii())
                        .map(|label| pinyin_initials(label))
                        .filter(|(han, _)| !han.is_empty())
                        .collect::<Vec<_>>()
                })
                .iter()
                .flat_map(|(han, mixed)| [han, mixed])
                .filter_map(|key| {
                    if key == term {
                        Some(5)
                    } else {
                        key.starts_with(term).then_some(8)
                    }
                })
                .min()
        } else {
            None
        };
        let rank = direct.into_iter().chain(phonetic).min()?;
        Some(total.saturating_add(rank))
    })
}
