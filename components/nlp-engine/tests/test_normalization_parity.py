"""Synthetic tests for normalization parity, anti-double-norm, and placeholder tokenization."""

from __future__ import annotations

import unicodedata

import pytest

from civiclens_nlp.features import build_tfidf_vectorizer, placeholder_safe_preprocessor
from civiclens_nlp.normalize import (
    NormalizationError,
    normalize_and_scrub,
    normalize_for_inference,
    normalize_text,
    scrub_text,
)


def test_unicode_nfc_zero_width_and_whitespace_with_casing_and_emoji_preserved() -> None:
    nfd_word = unicodedata.normalize("NFD", "Nin\u0303o")
    raw = f"  Please\u200B  pakiayos\uFEFF po sa {nfd_word} Street!! \U0001F64F\n\tSalamat!  "
    norm = normalize_text(raw)
    assert unicodedata.normalize("NFC", norm) == norm
    assert "\u200B" not in norm and "\uFEFF" not in norm
    assert "\n" not in norm and "\t" not in norm and "  " not in norm
    # Casing, punctuation, and emoji are deliberately preserved.
    assert norm.startswith("Please pakiayos po")
    assert "!!" in norm
    assert "\U0001F64F" in norm


def test_load_bearing_placeholder_order_and_pii_scrubbing() -> None:
    # Email before URL and @mention; URL before 4+ digit run; PH phone; 4+ digits; honorifics & native names.
    raw = (
        "Email citizen.test@agency.gov.ph or visit https://example.gov.ph/post/2026999 "
        "and tag @civic_user or call +63917-555-1234 ref 202601. "
        "Mayor Juan Dela Cruz at kay Maria pakiayos po 123 Rizal Street plate ABC 123D!"
    )
    result = normalize_and_scrub(raw)
    assert "<EMAIL>" in result
    assert "<URL>" in result
    assert "<USER>" in result
    assert "<PHONE>" in result
    assert "<NUM>" in result
    assert "<NAME>" in result
    assert "citizen.test@agency.gov.ph" not in result
    assert "https://example.gov.ph" not in result
    assert "@civic_user" not in result
    assert "917-555-1234" not in result
    assert "202601" not in result
    assert "Juan Dela Cruz" not in result
    assert "kay <NAME>" in result
    assert "ABC 123D" not in result


def test_anti_double_normalization_and_idempotency() -> None:
    raw = "Please check https://example.ph/advisory and ask Sir Pedro about ref 202655 🙏"
    once = normalize_and_scrub(raw)
    twice = normalize_and_scrub(once)
    assert twice == once

    # Training on already-normalized comment_text_norm must return text verbatim.
    assert normalize_for_inference(once, already_normalized=True) == once

    # Guard rejects accidental raw re-normalization when caller opts into strict check.
    with pytest.raises(NormalizationError):
        normalize_for_inference(once, already_normalized=False, reject_placeholders_if_raw=True)

    # scrub_text on raw vs normalized preserves expected hit metadata.
    scrub_res = scrub_text("Sir Pedro please fix 123 Rizal Street")
    assert scrub_res.modified is True
    assert "<NAME>" in scrub_res.text and "<NUM>" in scrub_res.text


def test_placeholder_safe_tfidf_prevents_collision_with_plain_words() -> None:
    corpus = [
        "Please check <URL> and ask <NAME> about url name <NUM> num po na sa ng",
        "Pakiayos po <USER> <EMAIL> <PHONE> url name num na",
    ]
    assert placeholder_safe_preprocessor("Ask <NAME> about NAME and <URL> url") == (
        "ask <NAME> about name and <URL> url"
    )

    vec = build_tfidf_vectorizer(ngram_range=(1, 1), min_df=1, max_df=1.0, preserve_placeholders=True)
    vec.fit(corpus)
    vocab = set(vec.get_feature_names_out())

    # Atomic placeholders stay distinct from literal English words.
    for ph in ("<URL>", "<USER>", "<EMAIL>", "<PHONE>", "<NUM>", "<NAME>"):
        assert ph in vocab
    for literal in ("url", "name", "num"):
        assert literal in vocab
    # Filipino 2-letter function/politeness words are preserved.
    for fil_tok in ("po", "na", "sa", "ng"):
        assert fil_tok in vocab
