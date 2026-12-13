use super::{is_cjk_char, IndexedDoc, WorkspaceCache};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// A posting is only a necessary condition for a substring match. ASCII word
/// tokens reject "ark" in "Markdown", so use sliding trigrams instead. A
/// one/two letter query can still use tag or CJK filters, then scan candidates.
pub(super) fn tokens(lower: &str) -> impl Iterator<Item = &str> {
    let mut previous_cjk = None;
    let mut ascii_run = 0;
    lower.char_indices().flat_map(move |(i, ch)| {
        let mut result = [None, None];
        if is_cjk_char(ch) {
            let end = i + ch.len_utf8();
            result[0] = Some(&lower[i..end]);
            if let Some(start) = previous_cjk {
                result[1] = Some(&lower[start..end]);
            }
            previous_cjk = Some(i);
            ascii_run = 0;
        } else {
            previous_cjk = None;
            if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
                ascii_run += 1;
                if ascii_run >= 3 {
                    result[0] = Some(&lower[i - 2..=i]);
                }
            } else {
                ascii_run = 0;
            }
        }
        result.into_iter().flatten()
    })
}

fn visit_keys(doc: &IndexedDoc, mut visit: impl FnMut(&str, bool)) {
    let mut unique = HashSet::new();
    for (_, _, lower) in &doc.body_lines {
        for token in tokens(lower) {
            if unique.insert(token) {
                visit(token, false);
            }
        }
    }
    for (tag, _) in &doc.tags {
        let lower = tag.to_lowercase();
        visit(&lower, true);
        for (end, _) in lower.match_indices('/') {
            visit(&lower[..end], true);
        }
    }
}

/// A long Markdown path is allocated once per document. While a search
/// holds an older snapshot, an edit copies only the posting sets it touches.
pub type Postings = HashMap<String, Arc<HashSet<Arc<str>>>>;

fn add_doc(index: &mut Postings, tags: &mut Postings, key: &str, doc: &IndexedDoc) {
    let shared: Arc<str> = Arc::from(key);
    visit_keys(doc, |token, is_tag| {
        let table = if is_tag { &mut *tags } else { &mut *index };
        let set = match table.get_mut(token) {
            Some(set) => set,
            None => table.entry(token.to_owned()).or_default(),
        };
        Arc::make_mut(set).insert(Arc::clone(&shared));
    });
}

impl WorkspaceCache {
    pub(super) fn rebuild_inverted_indices(&mut self) {
        self.inverted_tokens.clear();
        self.tag_index.clear();
        for (key, doc) in &self.docs {
            add_doc(&mut self.inverted_tokens, &mut self.tag_index, key, doc);
        }
    }

    pub(super) fn insert_document(&mut self, key: String, doc: Arc<IndexedDoc>) {
        add_doc(&mut self.inverted_tokens, &mut self.tag_index, &key, &doc);
        self.docs.insert(key, doc);
    }

    /// Touch only the changed document's postings. Prune empty entries to keep
    /// a long editing session from accumulating every word ever typed.
    pub(super) fn remove_document(&mut self, key: &str) {
        if let Some(doc) = self.docs.remove(key) {
            visit_keys(&doc, |token, is_tag| {
                let table = if is_tag {
                    &mut self.tag_index
                } else {
                    &mut self.inverted_tokens
                };
                if let Some(set) = table.get_mut(token) {
                    Arc::make_mut(set).remove(key);
                    if set.is_empty() {
                        table.remove(token);
                    }
                }
            });
        }
    }
}
