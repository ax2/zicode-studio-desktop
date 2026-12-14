use super::policy::BrowserPolicy;
use reqwest::Url;

const PLACEHOLDER: &str = "{query}";
const MAX_TEMPLATE_BYTES: usize = 16 * 1024;
const INVALID_TEMPLATE: &str =
    "Enter an HTTPS search template with one {query} in a query parameter value.";
const NON_PUBLIC_ADDRESS: &str = "The search template must use a public HTTPS address.";

pub(crate) fn validate(template: &str) -> Result<(), String> {
    if template.len() > MAX_TEMPLATE_BYTES
        || template
            .chars()
            .any(|character| character.is_control() || character.is_whitespace())
        || template.contains(['#', '\\'])
    {
        return Err(INVALID_TEMPLATE.into());
    }

    let Some((before, after)) = template.split_once(PLACEHOLDER) else {
        return Err(INVALID_TEMPLATE.into());
    };
    if before.contains(['{', '}'])
        || after.contains(['{', '}'])
        || template.as_bytes().windows(3).any(|part| {
            part[0] == b'%' && part[1] == b'7' && matches!(part[2], b'b' | b'B' | b'd' | b'D')
        })
    {
        return Err(INVALID_TEMPLATE.into());
    }

    let Some((_, query)) = template.split_once('?') else {
        return Err(INVALID_TEMPLATE.into());
    };
    if !query
        .split('&')
        .filter_map(|parameter| parameter.split_once('='))
        .any(|(name, value)| !name.is_empty() && value.contains(PLACEHOLDER))
    {
        return Err(INVALID_TEMPLATE.into());
    }

    // Keep the original template. A harmless replacement lets the URL parser
    // validate the same authority and fixed query syntax as an actual search.
    let sample = format!("{before}studio-search{after}");
    let url = Url::parse(&sample).map_err(|_| INVALID_TEMPLATE.to_owned())?;
    let authority = template
        .split_once("://")
        .map(|(scheme, rest)| (scheme, rest.split(['/', '?']).next().unwrap_or_default()));
    if url.scheme() != "https"
        || !authority.is_some_and(|(scheme, host)| {
            scheme.eq_ignore_ascii_case("https") && !host.is_empty() && !host.contains('@')
        })
        || !BrowserPolicy::public_web().permits(url.as_str())
    {
        return Err(NON_PUBLIC_ADDRESS.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::validate;

    #[test]
    fn accepts_one_placeholder_inside_a_public_https_parameter_value() {
        for template in [
            "https://search.example.org/find?q={query}&lang=zh-CN",
            "HTTPS://search.example.org:443/find?format=html&text=before-{query}-after",
            "https://搜索.example.org/?固定=%20&query={query}",
        ] {
            assert!(validate(template).is_ok(), "{template}");
        }
    }

    #[test]
    fn rejects_invalid_template_syntax_and_non_public_destinations() {
        for invalid in [
            "https://search.example.org/find?q=missing",
            "https://search.example.org/find?q={query}&duplicate={query}",
            "https://search.example.org/{query}?q=fixed",
            "https://search.example.org/?{query}=fixed",
            "https://search.example.org/?q&{query}",
            "https://search.example.org/?q={query}#fragment",
            "https://search.example.org/?q={query}#",
            "https://search.example.org/?q={query}&x={other}",
            "https://search.example.org/?q={query}&x=%7bother%7D",
            "https://search.example.org/?q={query}\n",
            "https://search.example.org/?q={query}&space=a b",
            "https:\\\\search.example.org/?q={query}",
            "https:///search.example.org/?q={query}",
            "https://@search.example.org/?q={query}",
            "https://user:password@search.example.org/?q={query}",
            "http://search.example.org/?q={query}",
            "https://localhost/?q={query}",
            "https://127.0.0.1/?q={query}",
            "https://10.0.0.1/?q={query}",
            "https://[::1]/?q={query}",
            "https://[fc00::1]/?q={query}",
        ] {
            assert!(validate(invalid).is_err(), "{invalid}");
        }
        let long = format!(
            "https://search.example.org/?q={{query}}&extra={}",
            "a".repeat(16384)
        );
        assert!(validate(&long).is_err());
    }
}
