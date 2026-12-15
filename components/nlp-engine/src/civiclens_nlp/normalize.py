"""Deterministic text normalization and PII scrubbing matching dataset_v2 parity.

Implements the exact L0 -> L1 normalization sequence and PII redaction order
verified at 12,073 / 12,073 (100.0000%) parity against
`edisonmalasan/nlp-data@d81a00bff12c14c3b5943aaca733adf3e87b51cd`
(`src/clean/normalize.py` followed by `src/clean/pii.py`).

Design invariants:
- Casing, punctuation, and Unicode emoji are preserved.
- Placeholder substitution order is load-bearing (emails -> URLs -> @mentions ->
  phones -> 4+ digit runs -> whitespace collapse -> PII scrub).
- Training on pre-normalized `comment_text_norm` must NOT double-normalize;
  use `normalize_for_inference()` only on raw DOM/collector text.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

NORMALIZATION_VERSION: str = "civiclens-v2-parity-1"

# --- Stage 1: L0 -> L1 normalization patterns ---

ZERO_WIDTH_RE = re.compile(r"[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]")

URL_RE = re.compile(
    r"(?:https?://|www\.)[^\s<>\"']+"
    r"|\b[\w.-]+\.(?:com|ph|net|org|gov|edu|io|co)(?:/[^\s<>\"']*)?",
    re.IGNORECASE,
)

URL_STRICT_RE = re.compile(r"(?:https?://|www\.)[^\s<>\"']+")

MENTION_RE = re.compile(r"@[\w.$-]+")

EMAIL_RE = re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b")

PHONE_RE = re.compile(r"(?<!\w)(?:\+?63|0)\d[\d\s\-().]{5,}\d(?!\w)")

LONG_DIGITS_RE = re.compile(r"\d{4,}")

WS_RE = re.compile(r"\s+")

NON_ALNUM_RE = re.compile(r"[^0-9a-z]+")

# --- Stage 2: PII scrubbing patterns ---

HONORIFICS: tuple[str, ...] = (
    "Mr",
    "Mrs",
    "Ms",
    "Mister",
    "Ma'am",
    "Mam",
    "Sir",
    "Madam",
    "Dr",
    "Engr",
    "Atty",
    "Hon",
    "Governor",
    "Mayor",
    "President",
)

NAME_AFTER_HONORIFIC_RE = re.compile(
    r"\b(?:"
    + "|".join(re.escape(h) for h in HONORIFICS)
    + r")\.?\s+(?:[A-Z][a-z]+\s+){0,2}[A-Z][a-z]+\b"
)

SIR_MADAM_RE = re.compile(
    r"\b(?:si\s+[A-Z][a-z]+|kung\s+si\s+[A-Z][a-z]+|"
    r"Mr\.?\s*[A-Z][a-z]+|Mrs\.?\s*[A-Z][a-z]+|Ms\.?\s*[A-Z][a-z]+)\b"
)

NATIVE_NAME_RE = re.compile(r"\b(?:ni|si|kay|niya|nila)\s+[A-Z][a-z]{2,}\b")

ADDRESS_RE = re.compile(
    r"\b\d{1,4}\s+[A-Z][a-z]+\s+(?:Street|St\.|Avenue|Ave\.|Road|Rd\.|"
    r"Barangay|Blk\.|Block|Floor|Fl\.|Phase|Puro| sitio)\b",
    re.IGNORECASE,
)

PLATE_RE = re.compile(r"\b[A-Z]{3}\s?\d{3}\s?[A-Z]{1,2}\b")

PLACEHOLDERS: tuple[str, ...] = (
    "<USER>",
    "<PHONE>",
    "<EMAIL>",
    "<URL>",
    "<NUM>",
    "<NAME>",
)

PLACEHOLDER_RE = re.compile(r"<(?:URL|USER|EMAIL|PHONE|NUM|NAME)>")


class NormalizationError(ValueError):
    """Raised when pre-normalized text is passed to a raw-only normalizer."""


@dataclass(frozen=True)
class ScrubResult:
    """Result of the Stage 2 PII redaction step."""

    text: str
    modified: bool
    hits: tuple[str, ...]


def normalize_text(text: str) -> str:
    """Run L0 -> L1 normalization (9 ordered steps, preserving casing/emoji)."""
    if not text:
        return ""

    # 1. NFC Unicode canonical composition
    out = unicodedata.normalize("NFC", text)
    # 2. Strip zero-width and bidi control characters
    out = ZERO_WIDTH_RE.sub("", out)
    # 3. Email before URL and @mention
    out = EMAIL_RE.sub("<EMAIL>", out)
    # 4. URLs
    out = URL_RE.sub("<URL>", out)
    # 5. @mentions
    out = MENTION_RE.sub("<USER>", out)
    # 6. Philippine / generic phone numbers
    out = PHONE_RE.sub("<PHONE>", out)
    # 7. Digit runs of 4 or more
    out = LONG_DIGITS_RE.sub("<NUM>", out)
    # 8. Collapse whitespace and strip
    out = WS_RE.sub(" ", out).strip()
    # 9. Casing, punctuation, and emoji preserved deliberately
    return out


def scrub_text(text: str) -> ScrubResult:
    """Run Stage 2 PII redaction over normalized text, preserving exact regex order."""
    if not text:
        return ScrubResult(text="", modified=False, hits=())

    hits: list[str] = []
    out = text

    def _sub(pattern: re.Pattern[str], repl: object, label: str) -> int:
        nonlocal out
        out, count = pattern.subn(repl, out)  # type: ignore[arg-type]
        if count:
            hits.append(f"{label}x{count}")
        return count

    _sub(EMAIL_RE, "<EMAIL>", "email")
    _sub(URL_STRICT_RE, "<URL>", "url")
    _sub(MENTION_RE, "<USER>", "mention")
    _sub(PHONE_RE, "<PHONE>", "phone")
    _sub(ADDRESS_RE, lambda m: re.sub(r"\d+", "<NUM>", m.group(0)), "address")
    _sub(PLATE_RE, "<NUM>", "plate")
    _sub(NAME_AFTER_HONORIFIC_RE, "<NAME>", "name")
    _sub(SIR_MADAM_RE, "<NAME>", "name")
    _sub(NATIVE_NAME_RE, lambda m: m.group(0).split(" ")[0] + " <NAME>", "name")
    _sub(LONG_DIGITS_RE, "<NUM>", "digits")

    return ScrubResult(text=out, modified=bool(hits), hits=tuple(hits))


def normalize_and_scrub(text: str) -> str:
    """Full L0 -> delivered `comment_text_norm` transform (`normalize_text` -> `scrub_text`)."""
    return scrub_text(normalize_text(text)).text


def normalize_for_inference(
    text: str,
    *,
    already_normalized: bool = False,
    reject_placeholders_if_raw: bool = False,
) -> str:
    """Normalize comment text with an explicit guard against accidental double-normalization.

    - When `already_normalized=True` (e.g. reading `comment_text_norm` from the
      training package), the text is returned verbatim without re-running
      regex substitutions.
    - When `already_normalized=False` (live DOM collector output), the full
      `normalize_and_scrub` pipeline is executed.
    """
    if not isinstance(text, str):
        raise TypeError(f"Expected str for comment text, received {type(text).__name__}")
    if already_normalized:
        return text
    if reject_placeholders_if_raw and PLACEHOLDER_RE.search(text):
        raise NormalizationError(
            "Input text already contains dataset redaction placeholders; pass "
            "already_normalized=True instead of double-normalizing."
        )
    return normalize_and_scrub(text)


def dedup_key(text: str) -> str:
    """Lowercase NFC alphanumeric dedup key matching upstream contract §6.6."""
    if not text:
        return ""
    key = unicodedata.normalize("NFC", text).lower()
    key = NON_ALNUM_RE.sub(" ", key)
    return WS_RE.sub(" ", key).strip()


def alnum_without_placeholders(text: str) -> str:
    """Strip redaction placeholders and non-alphanumerics for duplicate screening."""
    if not text:
        return ""
    stripped = PLACEHOLDER_RE.sub(" ", text)
    stripped = NON_ALNUM_RE.sub(" ", unicodedata.normalize("NFC", stripped).lower())
    return WS_RE.sub(" ", stripped).strip()


def casefold_whitespace(text: str) -> str:
    """Case-fold (Unicode casefold) and collapse whitespace for duplicate checks."""
    return WS_RE.sub(" ", (text or "").strip().casefold())


def whitespace_token_count(text: str) -> int:
    """Whitespace token count matching the dataset's `n_tokens` column."""
    return len(text.split()) if text else 0
