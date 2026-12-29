//! English currency, comma-grouped amounts, fraction signs and powers, verbalized before any English engine sees them: both Kokoro G2Ps drop the sign and lose `$1,234.56` entirely, the ONNX one drops `½` and both drop `²`, while bare integers, years and ordinals round-trip today and are deliberately left alone.

use std::borrow::Cow;

const ONES: [&str; 20] = [
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
];

const TENS: [&str; 10] = [
    "", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety",
];

const SCALES: [(u64, &str); 4] = [
    (1_000_000_000_000, "trillion"),
    (1_000_000_000, "billion"),
    (1_000_000, "million"),
    (1_000, "thousand"),
];

/// Above this the scale table runs out, so the token is left for the G2P.
const MAX_CARDINAL: u64 = 999_999_999_999_999;

/// `(sign, major singular, major plural, minor singular, minor plural)`.
const CURRENCIES: [(char, &str, &str, &str, &str); 3] = [
    ('$', "dollar", "dollars", "cent", "cents"),
    ('€', "euro", "euros", "cent", "cents"),
    ('£', "pound", "pounds", "penny", "pence"),
];

/// `(sign, count, part)`.
const FRACTIONS: [(char, u64, &str); 18] = [
    ('½', 1, "half"),
    ('¼', 1, "quarter"),
    ('¾', 3, "quarters"),
    ('⅓', 1, "third"),
    ('⅔', 2, "thirds"),
    ('⅕', 1, "fifth"),
    ('⅖', 2, "fifths"),
    ('⅗', 3, "fifths"),
    ('⅘', 4, "fifths"),
    ('⅙', 1, "sixth"),
    ('⅚', 5, "sixths"),
    ('⅐', 1, "seventh"),
    ('⅛', 1, "eighth"),
    ('⅜', 3, "eighths"),
    ('⅝', 5, "eighths"),
    ('⅞', 7, "eighths"),
    ('⅑', 1, "ninth"),
    ('⅒', 1, "tenth"),
];

fn under_hundred(n: u64) -> String {
    if n < 20 {
        return ONES[n as usize].to_string();
    }
    let (t, r) = (n / 10, n % 10);
    if r == 0 {
        TENS[t as usize].to_string()
    } else {
        // A hyphenated compound loses its second half in FluidAudio's G2P ("fifty-six" reads as "fifty").
        format!("{} {}", TENS[t as usize], ONES[r as usize])
    }
}

fn under_thousand(n: u64) -> String {
    if n < 100 {
        return under_hundred(n);
    }
    let (h, r) = (n / 100, n % 100);
    if r == 0 {
        format!("{} hundred", ONES[h as usize])
    } else {
        format!("{} hundred {}", ONES[h as usize], under_hundred(r))
    }
}

/// American reading: no "and" between the hundreds and the tens.
fn cardinal(n: u64) -> String {
    if n < 1_000 {
        return under_thousand(n);
    }
    let mut parts = Vec::new();
    let mut rest = n;
    for (value, name) in SCALES {
        if rest >= value {
            parts.push(format!("{} {name}", under_thousand(rest / value)));
            rest %= value;
        }
    }
    if rest > 0 {
        parts.push(under_thousand(rest));
    }
    parts.join(" ")
}

fn digits_spelled(digits: &str) -> String {
    digits
        .chars()
        .map(|c| ONES[(c as u8 - b'0') as usize])
        .collect::<Vec<_>>()
        .join(" ")
}

struct Amount {
    whole: u64,
    fraction: Option<String>,
    grouped: bool,
    /// Bytes consumed from the start of the number.
    len: usize,
}

/// Read an integer with optional `,` grouping and an optional `.dd` tail.
/// Malformed grouping claims nothing: `1,23` is likelier a list than a number.
fn read_amount(s: &str) -> Option<Amount> {
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    if i == 0 {
        return None;
    }
    let lead = i;
    let mut digits = s[..i].to_string();
    let mut grouped = false;
    while i + 3 < b.len()
        && b[i] == b','
        && b[i + 1..i + 4].iter().all(u8::is_ascii_digit)
        && (i + 4 >= b.len() || !b[i + 4].is_ascii_digit())
    {
        digits.push_str(&s[i + 1..i + 4]);
        i += 4;
        grouped = true;
    }
    if grouped && lead > 3 {
        return None;
    }
    if i < b.len() && b[i] == b',' && i + 1 < b.len() && b[i + 1].is_ascii_digit() {
        return None;
    }
    let whole: u64 = digits.parse().ok()?;
    if whole > MAX_CARDINAL {
        return None;
    }
    let mut fraction = None;
    if i + 1 < b.len() && b[i] == b'.' && b[i + 1].is_ascii_digit() {
        let start = i + 1;
        let mut j = start;
        while j < b.len() && b[j].is_ascii_digit() {
            j += 1;
        }
        fraction = Some(s[start..j].to_string());
        i = j;
    }
    Some(Amount {
        whole,
        fraction,
        grouped,
        len: i,
    })
}

fn money_words(amount: &Amount, units: (&str, &str, &str, &str)) -> String {
    let (major_one, major_many, minor_one, minor_many) = units;
    let major = |n: u64| {
        format!(
            "{} {}",
            cardinal(n),
            if n == 1 { major_one } else { major_many }
        )
    };
    match amount.fraction.as_deref() {
        None => major(amount.whole),
        Some(f) if f.len() == 2 => {
            let cents: u64 = f.parse().unwrap_or(0);
            let minor = format!(
                "{} {}",
                cardinal(cents),
                if cents == 1 { minor_one } else { minor_many }
            );
            match (amount.whole, cents) {
                (_, 0) => major(amount.whole),
                (0, _) => minor,
                _ => format!("{} and {minor}", major(amount.whole)),
            }
        }
        Some(f) => format!(
            "{} point {} {major_many}",
            cardinal(amount.whole),
            digits_spelled(f)
        ),
    }
}

fn plain_words(amount: &Amount) -> String {
    match amount.fraction.as_deref() {
        None => cardinal(amount.whole),
        Some(f) => format!("{} point {}", cardinal(amount.whole), digits_spelled(f)),
    }
}

fn fraction_at(s: &str) -> Option<(u64, &'static str, usize)> {
    let c = s.chars().next()?;
    let (_, count, part) = FRACTIONS.iter().find(|(sign, ..)| *sign == c)?;
    Some((*count, part, c.len_utf8()))
}

/// `1½` as "one and a half", with the bytes it took.
fn mixed_words(s: &str) -> Option<(String, usize)> {
    let whole = read_amount(s).filter(|a| a.fraction.is_none())?;
    let (count, part, len) = fraction_at(&s[whole.len..])?;
    let count = match (count, part) {
        (1, "eighth") => "an",
        (1, _) => "a",
        _ => ONES[count as usize],
    };
    let words = format!("{} and {count} {part}", cardinal(whole.whole));
    Some((words, whole.len + len))
}

fn fraction_words(s: &str) -> Option<(String, usize)> {
    fraction_at(s).map(|(count, part, len)| (format!("{} {part}", ONES[count as usize]), len))
}

/// A currency amount after its sign.
fn money(s: &str, units: (&str, &str, &str, &str)) -> Option<(String, usize)> {
    let (major_one, major_many, ..) = units;
    mixed_words(s)
        .map(|(words, len)| (format!("{words} {major_many}"), len))
        .or_else(|| {
            fraction_words(s).map(|(words, len)| (format!("{words} of a {major_one}"), len))
        })
        .or_else(|| read_amount(s).map(|a| (money_words(&a, units), a.len)))
}

/// `²` and `³` are powers after a number, a bracket, or a symbol or unit of one or two letters; after a longer word they mark a footnote, and beside another raised digit they are part of a longer exponent.
fn power_word(before: &str, rest: &str) -> Option<&'static str> {
    let (word, after) = rest
        .strip_prefix('²')
        .map(|after| ("squared", after))
        .or_else(|| rest.strip_prefix('³').map(|after| ("cubed", after)))?;
    let last = before.chars().next_back()?;
    let letters = before
        .chars()
        .rev()
        .take_while(|c| c.is_alphabetic())
        .count();
    let has_base = last.is_ascii_digit() || last == ')' || (1..=2).contains(&letters);
    let longer = after.starts_with(|c: char| c.is_numeric() && !c.is_ascii_digit());
    (has_base && !longer).then_some(word)
}

fn continues_dotted(s: &str) -> bool {
    s.strip_prefix('.')
        .is_some_and(|t| t.starts_with(|c: char| c.is_ascii_digit()))
}

/// Rewrite currency amounts, comma-grouped numbers, decimals, fraction signs and powers in `text` to words.
pub fn verbalize(text: &str) -> Cow<'_, str> {
    if !text.contains(|c: char| c.is_numeric()) {
        return Cow::Borrowed(text);
    }
    let mut out = String::with_capacity(text.len() + 32);
    let mut rest = text;
    let mut prev: Option<char> = None;
    let mut matched = false;
    while let Some(c) = rest.chars().next() {
        let mut claimed = None;
        if let Some((_, m1, mn, n1, nn)) = CURRENCIES.iter().find(|(sign, ..)| *sign == c) {
            claimed = money(&rest[c.len_utf8()..], (m1, mn, n1, nn))
                .map(|(words, len)| (words, c.len_utf8() + len));
        }
        let glued = matches!(prev, Some(p) if p.is_alphanumeric() || p == '_' || p == '.');
        if claimed.is_none() {
            claimed = fraction_words(rest).or_else(|| {
                let before = &text[..text.len() - rest.len()];
                power_word(before, rest).map(|word| (word.to_string(), c.len_utf8()))
            });
            if claimed.is_some() && out.ends_with(|c: char| c.is_alphanumeric() || c == ')') {
                out.push(' ');
            }
        }
        if claimed.is_none() && c == '.' && !glued {
            let tail = &rest[1..];
            let n = tail
                .find(|ch: char| !ch.is_ascii_digit())
                .unwrap_or(tail.len());
            if n > 0 && !continues_dotted(&tail[n..]) {
                claimed = Some((format!("point {}", digits_spelled(&tail[..n])), 1 + n));
            }
        }
        let at_number_start = claimed.is_none()
            && c.is_ascii_digit()
            && !matches!(prev, Some(p) if p.is_ascii_digit() || p == '.');
        if at_number_start {
            let read = mixed_words(rest).filter(|_| !glued).or_else(|| {
                read_amount(rest)
                    .filter(|a| {
                        a.grouped
                            || (a.fraction.is_some() && !glued && !continues_dotted(&rest[a.len..]))
                    })
                    .map(|a| (plain_words(&a), a.len))
            });
            match read {
                Some(words) => claimed = Some(words),
                None => {
                    let len = rest
                        .find(|ch: char| !ch.is_ascii_digit() && ch != ',' && ch != '.')
                        .unwrap_or(rest.len());
                    out.push_str(&rest[..len]);
                    prev = rest[..len].chars().last();
                    rest = &rest[len..];
                    continue;
                }
            }
        }
        match claimed {
            Some((words, len)) => {
                out.push_str(&words);
                if rest[len..].starts_with(char::is_alphanumeric) {
                    out.push(' ');
                }
                prev = rest[..len].chars().last();
                rest = &rest[len..];
                matched = true;
            }
            None => {
                out.push(c);
                prev = Some(c);
                rest = &rest[c.len_utf8()..];
            }
        }
    }
    if matched {
        Cow::Owned(out)
    } else {
        Cow::Borrowed(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_currency_amount_carries_its_unit() {
        assert_eq!(verbalize("$5"), "five dollars");
        assert_eq!(verbalize("$1"), "one dollar");
        assert_eq!(
            verbalize("He paid $1234"),
            "He paid one thousand two hundred thirty four dollars"
        );
        assert_eq!(
            verbalize("$1,234.56"),
            "one thousand two hundred thirty four dollars and fifty six cents"
        );
        assert_eq!(verbalize("€20.01"), "twenty euros and one cent");
        assert_eq!(verbalize("£3.50"), "three pounds and fifty pence");
        assert_eq!(verbalize("$0.99"), "ninety nine cents");
        assert_eq!(verbalize("$7.00"), "seven dollars");
    }

    #[test]
    fn a_fraction_sign_is_written_out_with_its_whole_and_its_currency() {
        for (text, want) in [
            ("Add 1½ cups", "Add one and a half cups"),
            (
                "2¾ and 1,234⅔",
                "two and three quarters and one thousand two hundred thirty four and two thirds",
            ),
            ("½ cup, ⅞", "one half cup, seven eighths"),
            ("2⅛ in", "two and an eighth in"),
            ("$½", "one half of a dollar"),
            ("€¾", "three quarters of a euro"),
            ("It cost £1½.", "It cost one and a half pounds."),
            ("v1½", "v1 one half"),
        ] {
            assert_eq!(verbalize(text), want, "{text:?}");
        }
    }

    #[test]
    fn a_raised_two_or_three_is_a_power_after_a_number_a_symbol_or_a_unit() {
        for (text, want) in [
            ("10² and x²", "10 squared and x squared"),
            ("5.5² is (a+b)³", "five point five squared is (a+b) cubed"),
            ("5 km², x²y", "5 km squared, x squared y"),
            ("as noted² here", "as noted² here"),
            ("10²³", "10²³"),
        ] {
            assert_eq!(verbalize(text), want, "{text:?}");
        }
    }

    #[test]
    fn a_comma_grouped_number_is_read_without_a_unit() {
        assert_eq!(verbalize("1,234"), "one thousand two hundred thirty four");
        assert_eq!(
            verbalize("2,500,000 people"),
            "two million five hundred thousand people"
        );
        assert_eq!(
            verbalize("1,234.5"),
            "one thousand two hundred thirty four point five"
        );
    }

    #[test]
    fn a_plain_decimal_reads_point_and_single_fraction_digits() {
        for (text, want) in [
            ("5.5", "five point five"),
            ("3.14", "three point one four"),
            ("12.5", "twelve point five"),
            ("0.05", "zero point zero five"),
            (".5", "point five"),
            ("It was .5 of it.", "It was point five of it."),
            ("It rose 5.5.", "It rose five point five."),
            ("a 5.5x zoom", "a five point five x zoom"),
            ("1.5,2.5", "one point five,two point five"),
        ] {
            assert_eq!(verbalize(text), want, "{text:?}");
        }
    }

    #[test]
    fn dotted_chains_and_glued_decimals_are_left_alone() {
        for text in [
            "I have 5.",
            "1.2.3",
            "192.168.1.1",
            "v1.5",
            "file_2.5",
            "a.5",
            "10:30",
        ] {
            assert_eq!(verbalize(text), text, "{text:?} must be left alone");
        }
    }

    #[test]
    fn bare_integers_years_and_ordinals_stay_with_the_g2p() {
        for text in [
            "Room 405",
            "It was 1999.",
            "3rd place",
            "10:05 PM",
            "IPv6",
            "1234",
        ] {
            assert_eq!(verbalize(text), text, "{text:?} must be left alone");
        }
    }

    #[test]
    fn a_malformed_group_or_an_unbounded_number_is_left_alone() {
        for text in ["1,23", "1,2345", "1234,567", "9,999,999,999,999,999,999"] {
            assert_eq!(verbalize(text), text, "{text:?} must be left alone");
        }
    }

    #[test]
    fn surrounding_prose_and_punctuation_survive() {
        assert_eq!(
            verbalize("Of 1,234, about $10 remains."),
            "Of one thousand two hundred thirty four, about ten dollars remains."
        );
    }

    #[test]
    fn text_without_digits_is_returned_borrowed() {
        assert!(matches!(verbalize("Hello world"), Cow::Borrowed(_)));
        assert!(matches!(verbalize("Room 405"), Cow::Borrowed(_)));
    }

    #[test]
    fn cardinals_cover_each_positional_shape() {
        assert_eq!(cardinal(0), "zero");
        assert_eq!(cardinal(19), "nineteen");
        assert_eq!(cardinal(40), "forty");
        assert_eq!(cardinal(405), "four hundred five");
        assert_eq!(cardinal(1_000), "one thousand");
        assert_eq!(cardinal(1_000_000_000), "one billion");
        assert_eq!(
            cardinal(987_654_321),
            "nine hundred eighty seven million six hundred fifty four thousand three hundred twenty one"
        );
    }
}
