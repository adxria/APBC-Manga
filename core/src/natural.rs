//! "Chapter 2" < "Chapter 10": digits compare as numbers, the rest ignores case.
use std::cmp::Ordering;

pub fn cmp(a: &str, b: &str) -> Ordering {
    let (mut x, mut y) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (x.peek().copied(), y.peek().copied()) {
            (None, None) => return a.cmp(b),
            (None, _) => return Ordering::Less,
            (_, None) => return Ordering::Greater,
            (Some(p), Some(q)) if p.is_ascii_digit() && q.is_ascii_digit() => {
                let o = cmp_num(&take_num(&mut x), &take_num(&mut y));
                if o != Ordering::Equal {
                    return o;
                }
            }
            (Some(p), Some(q)) => {
                let o = rank(p).cmp(&rank(q));
                if o != Ordering::Equal {
                    return o;
                }
                x.next();
                y.next();
            }
        }
    }
}

/// Path separators sort first so that "a/2.jpg" comes before "a b/1.jpg".
fn rank(c: char) -> (u8, char) {
    match c {
        '/' | '\\' => (0, '/'),
        _ => (1, c.to_lowercase().next().unwrap_or(c)),
    }
}

fn take_num(it: &mut std::iter::Peekable<std::str::Chars>) -> String {
    let mut s = String::new();
    while let Some(c) = it.peek().copied().filter(char::is_ascii_digit) {
        s.push(c);
        it.next();
    }
    let t = s.trim_start_matches('0');
    t.to_string()
}

fn cmp_num(a: &str, b: &str) -> Ordering {
    a.len().cmp(&b.len()).then_with(|| a.cmp(b))
}

#[cfg(test)]
mod tests {
    #[test]
    fn order() {
        let mut v = vec!["Ch 10", "ch 2", "Ch 2.5", "Ch 1", "Ch 001b", "p10.jpg", "p9.jpg"];
        v.sort_by(|a, b| super::cmp(a, b));
        assert_eq!(v, ["Ch 1", "Ch 001b", "ch 2", "Ch 2.5", "Ch 10", "p9.jpg", "p10.jpg"]);
    }
}
