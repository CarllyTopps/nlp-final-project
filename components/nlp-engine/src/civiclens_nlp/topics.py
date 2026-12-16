"""Independent multilingual topic modeling core module for CivicLens (Option C — Staged Hybrid).

Discovers non-overlapping civic concern topics exclusively over comments already
classified as actionable, strictly decoupled from the frozen EXP-10 classifier
checkpoint and aligned with the v1 `TopicAnalysis` schema in
`components/chrome-extension/app/analysis-contract.ts`.

Design highlights:
- Dual-text Filipino/Taglish/English preprocessing:
  1. Embedding text reuses `normalize_for_inference()` read-only and strips the
     6 dataset redaction placeholders (`<URL>`, `<USER>`, `<EMAIL>`, `<PHONE>`,
     `<NUM>`, `<NAME>`).
  2. c-TF-IDF text strips placeholders, applies a 3-layer stopword list
     (English + Tagalog/Filipino function words/enclitics/SMS shorthands +
     civic-request boilerplate), normalizes hyphenated Taglish prefixes
     (`^(?:paki|mag|nag|pag|ipa|i|ma|na)-`), and extracts bilingual (1, 2)-gram
     keyphrases via BM25-weighted c-TF-IDF + MMR diversity.
- Adaptive small-batch clustering:
  - Deduplicates near-identical normalized actionable texts when assessing
    distinctness and density while preserving an exact 1-to-1 partition of
    every input `commentRef`.
  - `N = 0` or `< min_actionable` (default 10) -> `insufficient_input`.
  - `10 <= N < 30` -> direct L2-normalized cosine `sklearn.cluster.HDBSCAN`.
  - `N >= 30` -> deterministic UMAP when `umap-learn` is installed, with a
    clean deterministic PCA + cosine `sklearn.cluster.HDBSCAN` fallback.
- Fail-closed injectable `EmbeddingProvider` protocol plus local-only
  `SentenceTransformerEmbedder` requiring no optional dependencies at import time.
"""

from __future__ import annotations

import hashlib
import hmac
import importlib
import math
import re
import unicodedata
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol, runtime_checkable

import numpy as np
from sklearn.cluster import HDBSCAN
from sklearn.decomposition import PCA
from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS, CountVectorizer

from .normalize import PLACEHOLDER_RE, WS_RE, normalize_for_inference

TOPIC_PIPELINE_VERSION: str = "civiclens-topics-v1"

DEFAULT_MIN_ACTIONABLE: int = 10
DEFAULT_UMAP_THRESHOLD: int = 30
DEFAULT_MIN_CLUSTER_SIZE: int = 3
DEFAULT_MAX_ADAPTIVE_CLUSTER_SIZE: int = 10
DEFAULT_MIN_SAMPLES: int = 2
DEFAULT_MIN_COHERENCE: float = 0.30
DEFAULT_MIN_KEYWORDS: int = 2
DEFAULT_MAX_KEYWORDS: int = 5
DEFAULT_LABEL_PHRASES: int = 2
DEFAULT_MMR_DIVERSITY: float = 0.30
DEFAULT_RANDOM_STATE: int = 42

_NORM_EPS: float = 1e-12
_SHA256_HEX_RE = re.compile(r"^[0-9a-f]{64}$")
_ALNUM_PRESENT_RE = re.compile(r"[0-9A-Za-z\u00C0-\u024F]")
_CANONICAL_SEP_RE = re.compile(r"[^0-9a-z\u00c0-\u024f]+")
_RAW_WORD_SPAN_RE = re.compile(
    r"[a-z0-9\u00c0-\u024f]+(?:[-'][a-z0-9\u00c0-\u024f]+)*"
)
_TAGLISH_PREFIX_RE = re.compile(r"^(?:paki|mag|nag|pag|ipa|i|ma|na)-", re.IGNORECASE)
_SMART_APOSTROPHE_RE = re.compile(r"[\u2018\u2019\u02bc]")
_DASH_VARIANTS_RE = re.compile(r"[\u2010-\u2015]")
_CTFIDF_TOKEN_PATTERN: str = r"(?u)\b[a-z0-9\u00c0-\u024f]{2,}\b"

# --- 3-layer multilingual stopword list (English + Tagalog/Filipino/SMS + Civic boilerplate) ---

ENGLISH_EXTRA_STOPWORDS: frozenset[str] = frozenset(
    {
        "dont",
        "cant",
        "wont",
        "isnt",
        "arent",
        "wasnt",
        "werent",
        "didnt",
        "doesnt",
        "hasnt",
        "havent",
        "hadnt",
        "wouldnt",
        "couldnt",
        "shouldnt",
        "thats",
        "theres",
        "heres",
        "whats",
        "whos",
        "youre",
        "theyre",
        "ive",
        "youve",
        "weve",
        "theyve",
        "im",
        "ill",
        "youll",
        "theyll",
        "lets",
        "gonna",
        "wanna",
        "gotta",
        "really",
        "actually",
        "just",
        "maybe",
        "already",
        "yet",
        "need",
        "needs",
        "needed",
        "want",
        "wants",
        "like",
        "make",
        "makes",
        "get",
        "gets",
        "got",
        "going",
        "come",
        "take",
        "let",
        "use",
        "try",
        "know",
        "think",
        "look",
        "right",
        "now",
        "today",
        "tomorrow",
        "yesterday",
        "soon",
        "thing",
        "things",
        "lot",
        "lots",
        "way",
        "day",
        "days",
        "week",
        "weeks",
        "month",
        "months",
        "year",
        "years",
        "time",
        "times",
        "ago",
        "cause",
        "cuz",
        "tho",
        "http",
        "https",
        "www",
    }
)

ENGLISH_STOPWORDS: frozenset[str] = frozenset(ENGLISH_STOP_WORDS) | ENGLISH_EXTRA_STOPWORDS

TAGALOG_FILIPINO_STOPWORDS: frozenset[str] = frozenset(
    {
        # Case markers, articles, linkers
        "ang",
        "ng",
        "nang",
        "sa",
        "mga",
        "si",
        "ni",
        "kay",
        "sina",
        "nina",
        "kina",
        "pang",
        "pan",
        "pam",
        # Pronouns
        "ako",
        "ko",
        "akin",
        "aking",
        "ikaw",
        "ka",
        "mo",
        "iyo",
        "iyong",
        "siya",
        "sya",
        "cya",
        "niya",
        "nya",
        "kanya",
        "kaniya",
        "kanyang",
        "kami",
        "namin",
        "amin",
        "aming",
        "tayo",
        "natin",
        "atin",
        "ating",
        "kayo",
        "kau",
        "kayu",
        "kyo",
        "ninyo",
        "nyo",
        "nyu",
        "nio",
        "inyo",
        "inyong",
        "sila",
        "sla",
        "cla",
        "nila",
        "kanila",
        "kanilang",
        "kita",
        "kata",
        # Demonstratives and locative pro-forms
        "ito",
        "itong",
        "itoy",
        "eto",
        "etong",
        "heto",
        "iyan",
        "iyang",
        "yan",
        "yang",
        "ayan",
        "iyon",
        "iyong",
        "yun",
        "yung",
        "ung",
        "yon",
        "yong",
        "un",
        "ayon",
        "dito",
        "dto",
        "d2",
        "rito",
        "diyan",
        "dyan",
        "jan",
        "riyan",
        "doon",
        "dun",
        "don",
        "roon",
        "ganito",
        "ganiyan",
        "ganyan",
        "ganoon",
        "ganon",
        "nung",
        "nong",
        "niyong",
        # Enclitics, politeness particles, discourse fillers
        "na",
        "pa",
        "ba",
        "po",
        "opo",
        "ho",
        "oho",
        "nga",
        "din",
        "rin",
        "daw",
        "raw",
        "man",
        "lang",
        "lng",
        "lamang",
        "naman",
        "nmn",
        "nman",
        "kaya",
        "pala",
        "yata",
        "tuloy",
        "muna",
        "kasi",
        "kc",
        "ksi",
        "kxe",
        "eh",
        "ah",
        "ha",
        "oh",
        "uy",
        "oi",
        "hoy",
        "naku",
        "ay",
        "hay",
        "grabe",
        "grbe",
        "talaga",
        "tlga",
        "tlg",
        "sobra",
        "sobrang",
        "sbra",
        "sbrang",
        "medyo",
        "baka",
        "bka",
        "halos",
        "mismo",
        "parang",
        "mukhang",
        # Conjunctions and prepositions
        "at",
        "pero",
        "ngunit",
        "subalit",
        "datapwat",
        "dahil",
        "dhl",
        "dhil",
        "sapagkat",
        "palibhasa",
        "kung",
        "kng",
        "qng",
        "kapag",
        "pag",
        "pg",
        "tuwing",
        "habang",
        "hanggang",
        "hnggang",
        "hnggng",
        "bago",
        "pagkatapos",
        "matapos",
        "tapos",
        "tpos",
        "tps",
        "simula",
        "mula",
        "buhat",
        "para",
        "pra",
        "pr",
        "upang",
        "bilang",
        "tungkol",
        "ukol",
        "hinggil",
        "laban",
        "bukod",
        "maliban",
        "kaysa",
        "kesa",
        "kahit",
        "kht",
        "khit",
        "maski",
        "bagaman",
        "basta",
        "pati",
        "kasama",
        "imbis",
        "imbes",
        "kundi",
        "liban",
        "alinsunod",
        # Interrogatives, negators, modals, existentials, quantifiers
        "ano",
        "anu",
        "anong",
        "sino",
        "sinu",
        "sinong",
        "saan",
        "san",
        "kailan",
        "kelan",
        "keln",
        "bakit",
        "bkt",
        "paano",
        "pano",
        "pno",
        "magkano",
        "ilan",
        "alin",
        "hindi",
        "hnd",
        "hndi",
        "ndi",
        "di",
        "huwag",
        "wag",
        "wala",
        "wla",
        "walang",
        "wlang",
        "may",
        "mayroon",
        "meron",
        "merong",
        "mrn",
        "mron",
        "ayaw",
        "ayw",
        "gusto",
        "gsto",
        "gustong",
        "pwede",
        "puwede",
        "pede",
        "pde",
        "pwde",
        "pwd",
        "maaari",
        "maari",
        "dapat",
        "dpt",
        "kailangan",
        "kelangan",
        "kaylangan",
        "klngan",
        "kailngan",
        "masyado",
        "masyadong",
        "lalo",
        "lalong",
        "mas",
        "pinaka",
        "higit",
        "lahat",
        "lht",
        "iba",
        "ibang",
        "ibng",
        "bawat",
        "marami",
        "maraming",
        "mrami",
        "mraming",
        "konti",
        "kaunti",
        "unti",
        "isa",
        "isang",
        "dalawa",
        "tatlo",
        "una",
        "unang",
        "huli",
        "huling",
        # Generic light verbs / time / SMS shorthands
        "mag",
        "nag",
        "naka",
        "maka",
        "ipa",
        "naging",
        "maging",
        "gawin",
        "gawa",
        "gagawa",
        "ginawa",
        "lagay",
        "ilagay",
        "maglagay",
        "tingnan",
        "tignan",
        "bigay",
        "ibigay",
        "magbigay",
        "kuha",
        "kumuha",
        "sabi",
        "sabihin",
        "alam",
        "malaman",
        "tagal",
        "matagal",
        "bilis",
        "mabilis",
        "agad",
        "ngayon",
        "ngayong",
        "bukas",
        "kahapon",
        "kanina",
        "mamaya",
        "araw",
        "linggo",
        "buwan",
        "taon",
        "oras",
        "banda",
        "bandang",
        "malapit",
        "loob",
        "labas",
        "tabi",
        "harap",
        "likod",
        "gilid",
        "taas",
        "baba",
        "gitna",
        "tapat",
        "lugar",
        "parte",
        "bahagi",
        "aq",
        "mu",
        "ku",
        "nmin",
        "ntin",
        "mg",
        "haha",
        "hahaha",
        "hehe",
        "lol",
        "lmao",
        "omg",
        "smh",
    }
)

CIVIC_BOILERPLATE_STOPWORDS: frozenset[str] = frozenset(
    {
        # Politeness & civic request framing
        "please",
        "pls",
        "plz",
        "plss",
        "plsss",
        "kindly",
        "sana",
        "paki",
        "pakiusap",
        "pakisuyo",
        "pakiayos",
        "pakicheck",
        "pacheck",
        "pakitingnan",
        "pakitignan",
        "patingin",
        "pakitulong",
        "patulong",
        "paasikaso",
        "pakiasikaso",
        "pakiaksyunan",
        "aksyunan",
        "aksyon",
        "umaksyon",
        "action",
        "request",
        "requesting",
        "requested",
        "requests",
        "suggest",
        "suggestion",
        "suggestions",
        "recommend",
        "recommendation",
        "appeal",
        "appealing",
        "petition",
        "panawagan",
        "nananawagan",
        "humihingi",
        "hingi",
        "tulong",
        "tulungan",
        "asikaso",
        "asikasuhin",
        "attention",
        "attn",
        "urgent",
        "urgently",
        "immediately",
        "asap",
        "hopefully",
        "hope",
        "hoping",
        "wish",
        "wishing",
        "pray",
        "praying",
        "followup",
        "update",
        "updates",
        "regarding",
        "concern",
        "concerns",
        "issue",
        "issues",
        "problem",
        "problems",
        "matter",
        "reklamo",
        "complain",
        "complaint",
        "complaints",
        "help",
        # Officials, vocatives, honorifics & generic agency addresses
        "mayor",
        "vice",
        "gov",
        "governor",
        "cong",
        "congressman",
        "congresswoman",
        "sen",
        "senator",
        "sec",
        "secretary",
        "dir",
        "director",
        "usec",
        "usek",
        "asec",
        "kap",
        "kapitan",
        "captain",
        "kagawad",
        "chairman",
        "chairwoman",
        "councilor",
        "konsehal",
        "hon",
        "honorable",
        "sir",
        "maam",
        "mam",
        "madam",
        "ms",
        "mr",
        "mrs",
        "boss",
        "chief",
        "head",
        "officer",
        "official",
        "officials",
        "admin",
        "administrator",
        "moderator",
        "page",
        "staff",
        "personnel",
        "office",
        "opisina",
        "tanggapan",
        "agency",
        "department",
        "dept",
        "lgu",
        "municipality",
        "munisipyo",
        "city",
        "lungsod",
        "province",
        "probinsya",
        "government",
        "gobyerno",
        "pamahalaan",
        "public",
        "publiko",
        "citizen",
        "citizens",
        "mamamayan",
        "resident",
        "residents",
        "residente",
        "constituent",
        "constituents",
        "community",
        "komunidad",
        "brgy",
        # Greetings & gratitude closings
        "dear",
        "hello",
        "hi",
        "hey",
        "good",
        "gud",
        "gd",
        "morning",
        "afternoon",
        "evening",
        "greetings",
        "magandang",
        "mgndang",
        "umaga",
        "hapon",
        "gabi",
        "salamat",
        "slmt",
        "slamat",
        "salamt",
        "pasasalamat",
        "thanks",
        "thank",
        "thankyou",
        "thx",
        "tks",
        "tnx",
        "ty",
        "tysm",
        "appreciate",
        "appreciated",
        "grateful",
        "kudos",
        "congrats",
        "congratulations",
        "mabuhay",
        "god",
        "bless",
        "blessed",
        "noted",
        "respect",
        "respectfully",
        "regards",
        "sincerely",
    }
)

ALL_TOPIC_STOPWORDS: frozenset[str] = (
    ENGLISH_STOPWORDS | TAGALOG_FILIPINO_STOPWORDS | CIVIC_BOILERPLATE_STOPWORDS
)


class TopicInputError(ValueError):
    """Raised when `actionable_comments` violates caller input invariants."""


class TopicModelUnavailableError(RuntimeError):
    """Raised when the optional topic embedding dependency or local model is unavailable."""


@runtime_checkable
class EmbeddingProvider(Protocol):
    """Protocol for injectable sentence embedding backends."""

    def embed(self, texts: Sequence[str]) -> np.ndarray:
        """Encode `texts` into a 2D finite numeric array of shape `(len(texts), dim)`."""
        ...


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


@dataclass(frozen=True)
class TopicConfig:
    """Validated, deterministic configuration for multilingual topic discovery."""

    min_actionable: int = DEFAULT_MIN_ACTIONABLE
    umap_threshold: int = DEFAULT_UMAP_THRESHOLD
    min_cluster_size: int = DEFAULT_MIN_CLUSTER_SIZE
    max_adaptive_cluster_size: int = DEFAULT_MAX_ADAPTIVE_CLUSTER_SIZE
    min_samples: int = DEFAULT_MIN_SAMPLES
    min_coherence: float = DEFAULT_MIN_COHERENCE
    min_keywords: int = DEFAULT_MIN_KEYWORDS
    max_keywords: int = DEFAULT_MAX_KEYWORDS
    label_phrases: int = DEFAULT_LABEL_PHRASES
    mmr_diversity: float = DEFAULT_MMR_DIVERSITY
    umap_n_neighbors: int = 10
    umap_n_components: int = 5
    pca_n_components: int = 5
    allow_single_cluster_fallback: bool = True
    random_state: int = DEFAULT_RANDOM_STATE
    already_normalized: bool = False
    max_topics: int | None = None
    near_dup_min_tokens: int = 8
    near_dup_jaccard_threshold: float = 0.85

    def __post_init__(self) -> None:
        if not _is_int(self.min_cluster_size) or self.min_cluster_size < 2:
            raise ValueError("min_cluster_size must be an integer >= 2.")
        if not _is_int(self.min_actionable) or self.min_actionable < self.min_cluster_size:
            raise ValueError("min_actionable must be an integer >= min_cluster_size.")
        if not _is_int(self.umap_threshold) or self.umap_threshold < self.min_actionable:
            raise ValueError("umap_threshold must be an integer >= min_actionable.")
        if (
            not _is_int(self.max_adaptive_cluster_size)
            or self.max_adaptive_cluster_size < self.min_cluster_size
        ):
            raise ValueError("max_adaptive_cluster_size must be >= min_cluster_size.")
        if not _is_int(self.min_samples) or self.min_samples < 1:
            raise ValueError("min_samples must be an integer >= 1.")
        if (
            isinstance(self.min_coherence, bool)
            or not isinstance(self.min_coherence, (int, float))
            or not math.isfinite(self.min_coherence)
            or not (-1.0 <= float(self.min_coherence) <= 1.0)
        ):
            raise ValueError("min_coherence must be a finite float in [-1.0, 1.0].")
        if not _is_int(self.min_keywords) or self.min_keywords < 1:
            raise ValueError("min_keywords must be an integer >= 1.")
        if not _is_int(self.max_keywords) or self.max_keywords < self.min_keywords:
            raise ValueError("max_keywords must be an integer >= min_keywords.")
        if not _is_int(self.label_phrases) or self.label_phrases < 1:
            raise ValueError("label_phrases must be an integer >= 1.")
        if (
            isinstance(self.mmr_diversity, bool)
            or not isinstance(self.mmr_diversity, (int, float))
            or not math.isfinite(self.mmr_diversity)
            or not (0.0 <= float(self.mmr_diversity) <= 1.0)
        ):
            raise ValueError("mmr_diversity must be a finite float in [0.0, 1.0].")
        if not _is_int(self.umap_n_neighbors) or self.umap_n_neighbors < 2:
            raise ValueError("umap_n_neighbors must be an integer >= 2.")
        if not _is_int(self.umap_n_components) or self.umap_n_components < 2:
            raise ValueError("umap_n_components must be an integer >= 2.")
        if not _is_int(self.pca_n_components) or self.pca_n_components < 2:
            raise ValueError("pca_n_components must be an integer >= 2.")
        if not isinstance(self.allow_single_cluster_fallback, bool):
            raise ValueError("allow_single_cluster_fallback must be a bool.")
        if not _is_int(self.random_state) or self.random_state < 0:
            raise ValueError("random_state must be a non-negative integer.")
        if not isinstance(self.already_normalized, bool):
            raise ValueError("already_normalized must be a bool.")
        if self.max_topics is not None and (not _is_int(self.max_topics) or self.max_topics < 1):
            raise ValueError("max_topics must be None or a positive integer.")
        if not _is_int(self.near_dup_min_tokens) or self.near_dup_min_tokens < 3:
            raise ValueError("near_dup_min_tokens must be an integer >= 3.")
        if (
            isinstance(self.near_dup_jaccard_threshold, bool)
            or not isinstance(self.near_dup_jaccard_threshold, (int, float))
            or not math.isfinite(self.near_dup_jaccard_threshold)
            or not (0.0 < float(self.near_dup_jaccard_threshold) <= 1.0)
        ):
            raise ValueError("near_dup_jaccard_threshold must be in (0.0, 1.0].")


# --- Cryptographic verification & optional SentenceTransformer embedder ---


def compute_model_dir_sha256(model_dir: str | Path) -> str:
    """Compute a deterministic SHA-256 manifest digest over a local model directory.

    Rejects missing directories, empty directories, and symlinks (fail-closed).
    """
    base = Path(model_dir)
    if base.is_symlink() or not base.exists() or not base.is_dir():
        raise TopicModelUnavailableError(
            "Local topic embedding model directory is not available."
        )

    entries: list[tuple[str, Path]] = []
    stack: list[Path] = [base]
    while stack:
        current = stack.pop()
        for child in sorted(current.iterdir(), key=lambda p: p.name):
            if child.is_symlink():
                raise TopicModelUnavailableError(
                    "Local topic embedding model directory contains a prohibited symlink."
                )
            if child.is_dir():
                stack.append(child)
            elif child.is_file():
                rel = child.relative_to(base).as_posix()
                entries.append((rel, child))

    if not entries:
        raise TopicModelUnavailableError(
            "Local topic embedding model directory contains no model files."
        )

    entries.sort(key=lambda item: item[0])
    manifest = hashlib.sha256()
    for rel, file_path in entries:
        file_hash = hashlib.sha256()
        size = 0
        with file_path.open("rb") as fh:
            for chunk in iter(lambda: fh.read(65536), b""):
                size += len(chunk)
                file_hash.update(chunk)
        manifest.update(f"{rel}\0{size}\0{file_hash.hexdigest()}\n".encode("utf-8"))
    return manifest.hexdigest()


class SentenceTransformerEmbedder:
    """Fail-closed local-only `EmbeddingProvider` backed by optional `sentence-transformers`.

    Construction validates arguments without touching the network or importing
    `sentence-transformers`. Dependency import, local directory validation,
    optional SHA-256 verification, and model loading happen lazily on first
    `embed()` call and raise `TopicModelUnavailableError` on any missing
    dependency, missing model directory, symlink, or integrity mismatch so
    `discover_topics()` degrades cleanly to `status: "unavailable"`.
    """

    def __init__(
        self,
        model_dir: str | Path,
        expected_sha256: str | None = None,
        local_files_only: bool = True,
        *,
        batch_size: int = 32,
        normalize_embeddings: bool = True,
        device: str | None = "cpu",
    ) -> None:
        if not isinstance(model_dir, (str, Path)) or not str(model_dir).strip():
            raise ValueError("model_dir must be a non-empty path.")
        if expected_sha256 is not None:
            if not isinstance(expected_sha256, str) or not _SHA256_HEX_RE.fullmatch(
                expected_sha256.strip().lower()
            ):
                raise ValueError(
                    "expected_sha256 must be a 64-character hexadecimal SHA-256 string."
                )
            expected_sha256 = expected_sha256.strip().lower()
        if not isinstance(local_files_only, bool):
            raise ValueError("local_files_only must be a bool.")
        if not _is_int(batch_size) or batch_size < 1:
            raise ValueError("batch_size must be a positive integer.")
        if not isinstance(normalize_embeddings, bool):
            raise ValueError("normalize_embeddings must be a bool.")
        if device is not None and (not isinstance(device, str) or not device.strip()):
            raise ValueError("device must be None or a non-empty string.")

        self._model_dir = Path(model_dir)
        self._expected_sha256 = expected_sha256
        self._local_files_only = local_files_only
        self._batch_size = batch_size
        self._normalize_embeddings = normalize_embeddings
        self._device = device
        self._model: Any = None

    @property
    def local_files_only(self) -> bool:
        return self._local_files_only

    @property
    def expected_sha256(self) -> str | None:
        return self._expected_sha256

    def __repr__(self) -> str:
        return (
            f"SentenceTransformerEmbedder(model_name={self._model_dir.name!r}, "
            f"local_files_only={self._local_files_only}, "
            f"sha256_pinned={self._expected_sha256 is not None})"
        )

    def _ensure_loaded(self) -> Any:
        if self._model is not None:
            return self._model

        if self._local_files_only:
            if self._model_dir.is_symlink() or not self._model_dir.exists() or not self._model_dir.is_dir():
                raise TopicModelUnavailableError(
                    "Local topic embedding model directory is not available."
                )

        if self._expected_sha256 is not None:
            actual_sha256 = compute_model_dir_sha256(self._model_dir)
            if not hmac.compare_digest(actual_sha256, self._expected_sha256):
                raise TopicModelUnavailableError(
                    "Local topic embedding model SHA-256 verification failed."
                )
        elif self._local_files_only:
            # Verify the directory has files and no prohibited symlinks even when unpinned.
            compute_model_dir_sha256(self._model_dir)

        try:
            st_module = importlib.import_module("sentence_transformers")
        except ImportError as exc:
            raise TopicModelUnavailableError(
                "Optional topic modeling dependency 'sentence-transformers' is not installed."
            ) from exc

        model_cls = getattr(st_module, "SentenceTransformer", None)
        if model_cls is None:
            raise TopicModelUnavailableError(
                "Installed 'sentence-transformers' package does not expose SentenceTransformer."
            )

        try:
            kwargs: dict[str, Any] = {"local_files_only": self._local_files_only}
            if self._device is not None:
                kwargs["device"] = self._device
            self._model = model_cls(str(self._model_dir), **kwargs)
        except Exception as exc:
            raise TopicModelUnavailableError(
                "Local topic embedding model could not be loaded."
            ) from exc

        return self._model

    def embed(self, texts: Sequence[str]) -> np.ndarray:
        """Encode `texts` into a 2D float64 embedding matrix."""
        model = self._ensure_loaded()
        text_list = list(texts)
        if not text_list:
            return np.empty((0, 0), dtype=np.float64)
        encoded = model.encode(
            text_list,
            batch_size=self._batch_size,
            show_progress_bar=False,
            convert_to_numpy=True,
            normalize_embeddings=self._normalize_embeddings,
        )
        return np.asarray(encoded, dtype=np.float64)


# --- Dual-text Taglish/Filipino/English preprocessing ---


def _strip_placeholders(normalized_text: str) -> str:
    """Remove all 6 redaction placeholders and collapse whitespace."""
    if not normalized_text:
        return ""
    stripped = PLACEHOLDER_RE.sub(" ", normalized_text)
    return WS_RE.sub(" ", stripped).strip()


def prepare_embedding_text(raw_text: str, *, already_normalized: bool = False) -> str:
    """Track A preprocessing: `normalize_for_inference()` (read-only) then strip 6 PII placeholders."""
    norm = normalize_for_inference(raw_text, already_normalized=already_normalized)
    return _strip_placeholders(norm)


def _ctfidf_tokens_from_norm(normalized_text: str) -> list[str]:
    """Tokenize normalized text for c-TF-IDF with Taglish prefix normalization and 3-layer stopwords."""
    stripped = _strip_placeholders(normalized_text)
    if not stripped:
        return []

    lowered = unicodedata.normalize("NFC", stripped).casefold()
    lowered = _SMART_APOSTROPHE_RE.sub("'", lowered)
    lowered = _DASH_VARIANTS_RE.sub("-", lowered)

    tokens: list[str] = []
    for span in _RAW_WORD_SPAN_RE.findall(lowered):
        # First check full span with apostrophes stripped (e.g. "ma'am" -> "maam", "don't" -> "dont").
        compact_span = span.replace("'", "")
        if compact_span in ALL_TOPIC_STOPWORDS:
            continue

        # Normalize hyphenated Taglish prefixes (paki-, mag-, nag-, pag-, ipa-, i-, ma-, na-).
        unprefixed = _TAGLISH_PREFIX_RE.sub("", span)

        for part in unprefixed.split("-"):
            clean = part.replace("'", "")
            if len(clean) < 2 or clean.isdigit():
                continue
            if clean in ALL_TOPIC_STOPWORDS:
                continue
            tokens.append(clean)
    return tokens


def prepare_ctfidf_text(raw_text: str, *, already_normalized: bool = False) -> str:
    """Track B preprocessing: strip placeholders, normalize Taglish prefixes, filter 3-layer stopwords."""
    norm = normalize_for_inference(raw_text, already_normalized=already_normalized)
    return " ".join(_ctfidf_tokens_from_norm(norm))


def _canonical_dedup_key(normalized_text: str) -> str:
    """Placeholder-stripped, NFC-casefolded alphanumeric dedup key for near-identical screening."""
    stripped = _strip_placeholders(normalized_text)
    if not stripped:
        return ""
    lowered = unicodedata.normalize("NFC", stripped).casefold()
    alnum = _CANONICAL_SEP_RE.sub(" ", lowered)
    return WS_RE.sub(" ", alnum).strip()


# --- Near-identical deduplication preserving 1-to-1 commentRef mapping ---


@dataclass
class _CanonicalGroup:
    canonical_key: str
    embedding_text: str
    ctfidf_text: str
    member_refs: list[str]
    trigrams: frozenset[tuple[str, str, str]] | None


def _build_word_trigrams(
    canonical_key: str,
    *,
    min_tokens: int,
) -> frozenset[tuple[str, str, str]] | None:
    tokens = canonical_key.split()
    if len(tokens) < min_tokens:
        return None
    return frozenset(
        (tokens[i], tokens[i + 1], tokens[i + 2]) for i in range(len(tokens) - 2)
    )


def _deduplicate_actionable(
    validated_comments: Sequence[tuple[str, str]],
    config: TopicConfig,
) -> tuple[list[_CanonicalGroup], list[str]]:
    """Deduplicate exact and word-trigram near-identical actionable texts deterministically.

    Returns `(canonical_groups, unusable_refs)` where every input `commentRef`
    appears in either exactly one group's `member_refs` or `unusable_refs`.
    """
    exact_index: dict[str, int] = {}
    groups: list[_CanonicalGroup] = []
    unusable_refs: list[str] = []

    for ref, raw_text in validated_comments:
        norm_text = normalize_for_inference(
            raw_text, already_normalized=config.already_normalized
        )
        emb_text = _strip_placeholders(norm_text)
        key = _canonical_dedup_key(norm_text)
        if not key or not _ALNUM_PRESENT_RE.search(emb_text):
            unusable_refs.append(ref)
            continue

        existing_idx = exact_index.get(key)
        if existing_idx is not None:
            groups[existing_idx].member_refs.append(ref)
            continue

        trigrams = _build_word_trigrams(key, min_tokens=config.near_dup_min_tokens)
        merged_idx: int | None = None
        if trigrams:
            for idx, group in enumerate(groups):
                if not group.trigrams:
                    continue
                inter = len(trigrams & group.trigrams)
                if inter == 0:
                    continue
                union = len(trigrams) + len(group.trigrams) - inter
                if union > 0 and (inter / union) >= config.near_dup_jaccard_threshold:
                    merged_idx = idx
                    break

        if merged_idx is not None:
            groups[merged_idx].member_refs.append(ref)
            continue

        ctfidf_text = " ".join(_ctfidf_tokens_from_norm(norm_text))
        exact_index[key] = len(groups)
        groups.append(
            _CanonicalGroup(
                canonical_key=key,
                embedding_text=emb_text,
                ctfidf_text=ctfidf_text,
                member_refs=[ref],
                trigrams=trigrams,
            )
        )

    return groups, unusable_refs


# --- Adaptive clustering & coherence calculation ---


def compute_adaptive_min_cluster_size(n_distinct: int, config: TopicConfig) -> int:
    """Compute adaptive HDBSCAN `min_cluster_size` across small and larger post batches."""
    if n_distinct < config.umap_threshold:
        return config.min_cluster_size
    scaled = int(round(0.05 * n_distinct))
    return max(config.min_cluster_size, min(config.max_adaptive_cluster_size, scaled))


def _l2_normalize_rows(matrix: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """L2-normalize rows and return `(unit_matrix, valid_row_mask)`."""
    norms = np.linalg.norm(matrix, axis=1)
    valid_mask = norms > _NORM_EPS
    unit = np.zeros_like(matrix, dtype=np.float64)
    if np.any(valid_mask):
        unit[valid_mask] = matrix[valid_mask] / norms[valid_mask, np.newaxis]
    return unit, valid_mask


def _reduce_for_large_batch(
    unit_embeddings: np.ndarray,
    config: TopicConfig,
) -> tuple[np.ndarray, str]:
    """Deterministic UMAP (when installed) or deterministic PCA fallback for `N >= umap_threshold`.

    Returns `(clustering_matrix, hdbscan_metric)`.
    """
    n_samples, dim = unit_embeddings.shape
    if dim <= 2:
        return unit_embeddings, "cosine"

    # Attempt optional deterministic UMAP first.
    try:
        umap_module = importlib.import_module("umap")
        umap_cls = getattr(umap_module, "UMAP", None)
    except ImportError:
        umap_cls = None

    if umap_cls is not None:
        n_neighbors = max(2, min(config.umap_n_neighbors, n_samples - 1))
        n_components = max(2, min(config.umap_n_components, n_samples - 2, dim))
        if n_components >= 2 and n_neighbors < n_samples:
            reducer = umap_cls(
                n_neighbors=n_neighbors,
                n_components=n_components,
                min_dist=0.0,
                metric="cosine",
                random_state=config.random_state,
                n_jobs=1,
            )
            reduced = np.asarray(reducer.fit_transform(unit_embeddings), dtype=np.float64)
            if reduced.ndim == 2 and reduced.shape[0] == n_samples and np.all(np.isfinite(reduced)):
                return reduced, "euclidean"

    # Clean deterministic fallback: full-SVD PCA + cosine HDBSCAN.
    n_components = max(2, min(config.pca_n_components, n_samples, dim))
    pca = PCA(n_components=n_components, svd_solver="full")
    reduced = np.asarray(pca.fit_transform(unit_embeddings), dtype=np.float64)
    if (
        reduced.ndim != 2
        or not np.all(np.isfinite(reduced))
        or float(np.max(np.linalg.norm(reduced, axis=1))) <= _NORM_EPS
    ):
        return unit_embeddings, "cosine"
    return reduced, "cosine"


def _cluster_embeddings(
    unit_embeddings: np.ndarray,
    config: TopicConfig,
) -> np.ndarray:
    """Run adaptive HDBSCAN clustering over distinct L2-normalized embeddings."""
    n_distinct = unit_embeddings.shape[0]
    min_cluster_size = compute_adaptive_min_cluster_size(n_distinct, config)
    min_samples = min(config.min_samples, min_cluster_size)

    if n_distinct < config.umap_threshold:
        cluster_input = unit_embeddings
        metric = "cosine"
    else:
        cluster_input, metric = _reduce_for_large_batch(unit_embeddings, config)

    clusterer = HDBSCAN(
        min_cluster_size=min_cluster_size,
        min_samples=min_samples,
        metric=metric,
        allow_single_cluster=False,
    )
    labels = np.asarray(clusterer.fit_predict(cluster_input), dtype=np.int64)

    # If the batch contains only a single coherent theme, EOM with allow_single_cluster=False
    # marks everything as -1; allow a controlled single-cluster retry gated by min_coherence.
    if config.allow_single_cluster_fallback and np.all(labels < 0):
        fallback_clusterer = HDBSCAN(
            min_cluster_size=min_cluster_size,
            min_samples=min_samples,
            metric=metric,
            allow_single_cluster=True,
        )
        labels = np.asarray(fallback_clusterer.fit_predict(cluster_input), dtype=np.int64)

    return labels


def _mean_pairwise_cosine(unit_vectors: np.ndarray) -> float:
    """Compute exact mean off-diagonal pairwise cosine similarity over unit vectors."""
    k = unit_vectors.shape[0]
    if k < 2:
        return 0.0
    summed = unit_vectors.sum(axis=0)
    mean_sim = float((float(np.dot(summed, summed)) - k) / (k * (k - 1)))
    return max(-1.0, min(1.0, mean_sim))


def _prune_boundary_outliers(
    indices: list[int],
    unit_active: np.ndarray,
    *,
    min_coherence: float,
) -> tuple[list[int], list[int]]:
    """Single-pass leave-one-out cosine filter to detach orthogonal boundary outliers.

    In high-dimensional cosine HDBSCAN, distant orthogonal outliers can attach to
    a dense cluster right before inter-cluster merges. A single non-iterative pass
    against the initial cluster mean ejects near-orthogonal hangers-on cleanly
    without overfitting random noise blobs.
    """
    k = len(indices)
    if k < 2 or min_coherence <= 0.0:
        return indices, []

    sub = unit_active[indices]
    summed = sub.sum(axis=0)
    loo_sims = (sub @ summed - 1.0) / (k - 1)
    member_floor = 0.5 * min_coherence

    kept: list[int] = []
    pruned: list[int] = []
    for g_idx, sim_val in zip(indices, loo_sims.tolist()):
        if sim_val >= member_floor:
            kept.append(g_idx)
        else:
            pruned.append(g_idx)
    return kept, pruned


# --- BM25-weighted c-TF-IDF + MMR diversity + extractive labeling ---


def _char_trigrams(text: str) -> Counter[str]:
    padded = f" {text} "
    if len(padded) < 3:
        return Counter({padded: 1})
    return Counter(padded[i : i + 3] for i in range(len(padded) - 2))


def _phrase_similarity(phrase_a: str, phrase_b: str) -> float:
    """Combined lexical containment + character-trigram cosine similarity in [0, 1]."""
    if phrase_a == phrase_b:
        return 1.0

    tokens_a = set(phrase_a.split())
    tokens_b = set(phrase_b.split())
    overlap = 0.0
    if tokens_a and tokens_b:
        denom = min(len(tokens_a), len(tokens_b))
        overlap = len(tokens_a & tokens_b) / denom

    tri_a = _char_trigrams(phrase_a)
    tri_b = _char_trigrams(phrase_b)
    norm_a = math.sqrt(sum(v * v for v in tri_a.values()))
    norm_b = math.sqrt(sum(v * v for v in tri_b.values()))
    char_cos = 0.0
    if norm_a > 0.0 and norm_b > 0.0:
        shared = set(tri_a.keys()) & set(tri_b.keys())
        dot = sum(tri_a[k] * tri_b[k] for k in shared)
        char_cos = dot / (norm_a * norm_b)

    return max(overlap, char_cos)


def _select_mmr_phrases(
    scored_candidates: list[tuple[str, float]],
    *,
    top_n: int,
    diversity: float,
) -> list[str]:
    """Select diverse high-relevance keyphrases via Maximal Marginal Relevance (MMR)."""
    if not scored_candidates or top_n <= 0:
        return []

    # Deterministic pre-sort and cap candidate pool for fast O(M * top_n) selection.
    pool = sorted(scored_candidates, key=lambda item: (-item[1], item[0]))[: max(top_n * 6, 30)]
    max_score = pool[0][1]
    if max_score <= 0.0:
        return []

    normalized = [(phrase, score / max_score) for phrase, score in pool]
    selected: list[str] = [normalized[0][0]]
    remaining = normalized[1:]
    rel_weight = 1.0 - diversity

    while remaining and len(selected) < top_n:
        best_idx = 0
        best_key: tuple[float, float, str] | None = None
        for idx, (phrase, rel) in enumerate(remaining):
            redundancy = max(_phrase_similarity(phrase, chosen) for chosen in selected)
            mmr_score = (rel_weight * rel) - (diversity * redundancy)
            # Maximize mmr_score, then relevance, then break ties lexicographically ascending.
            candidate_key = (round(mmr_score, 12), round(rel, 12), phrase)
            if best_key is None or (
                candidate_key[0] > best_key[0]
                or (candidate_key[0] == best_key[0] and candidate_key[1] > best_key[1])
                or (
                    candidate_key[0] == best_key[0]
                    and candidate_key[1] == best_key[1]
                    and candidate_key[2] < best_key[2]
                )
            ):
                best_key = candidate_key
                best_idx = idx
        selected.append(remaining.pop(best_idx)[0])

    return selected


def _compose_extractive_label(keywords: Sequence[str], *, max_phrases: int) -> str:
    """Compose an honest extractive label (`phrase 1 · phrase 2`) from MMR-selected keyphrases."""
    if not keywords:
        return ""
    chosen: list[str] = [keywords[0]]
    used_tokens: set[str] = set(keywords[0].split())

    # Prefer phrases that add fresh tokens to the label; fall back to next MMR keyword if needed.
    for kw in keywords[1:]:
        if len(chosen) >= max_phrases:
            break
        kw_tokens = set(kw.split())
        if not (kw_tokens & used_tokens):
            chosen.append(kw)
            used_tokens.update(kw_tokens)

    if len(chosen) < max_phrases:
        for kw in keywords[1:]:
            if len(chosen) >= max_phrases:
                break
            if kw not in chosen:
                chosen.append(kw)

    return " · ".join(chosen)


def _extract_cluster_keywords(
    cluster_docs: dict[int, list[str]],
    config: TopicConfig,
) -> dict[int, tuple[list[str], str]]:
    """Compute BM25-weighted c-TF-IDF (1, 2)-gram scores and MMR keywords/labels per cluster."""
    cluster_ids = sorted(cluster_docs.keys())
    if not cluster_ids:
        return {}

    flat_docs: list[str] = []
    doc_cluster_slices: dict[int, tuple[int, int]] = {}
    for cid in cluster_ids:
        start = len(flat_docs)
        docs = [d for d in cluster_docs[cid] if d.strip()]
        flat_docs.extend(docs)
        doc_cluster_slices[cid] = (start, len(flat_docs))

    if not flat_docs:
        return {cid: ([], "") for cid in cluster_ids}

    vectorizer = CountVectorizer(
        ngram_range=(1, 2),
        token_pattern=_CTFIDF_TOKEN_PATTERN,
        lowercase=False,
        min_df=1,
        dtype=np.float64,
    )
    try:
        doc_term = vectorizer.fit_transform(flat_docs)
    except ValueError:
        # Empty vocabulary (e.g. every cluster contained only stopwords/boilerplate).
        return {cid: ([], "") for cid in cluster_ids}

    vocab = vectorizer.get_feature_names_out()
    n_terms = len(vocab)
    n_classes = len(cluster_ids)
    if n_terms == 0:
        return {cid: ([], "") for cid in cluster_ids}

    # Sublinear per-comment TF summed per class prevents a single repetitive comment
    # from dominating a cluster's c-TF-IDF profile.
    class_tf = np.zeros((n_classes, n_terms), dtype=np.float64)
    class_doc_support = np.zeros((n_classes, n_terms), dtype=np.int64)
    for row_idx, cid in enumerate(cluster_ids):
        start, end = doc_cluster_slices[cid]
        if end <= start:
            continue
        sub = doc_term[start:end].toarray()
        present = sub > 0.0
        sublinear = np.where(present, 1.0 + np.log(np.where(present, sub, 1.0)), 0.0)
        class_tf[row_idx] = sublinear.sum(axis=0)
        class_doc_support[row_idx] = present.sum(axis=0)

    # BM25-weighted c-TF-IDF (guaranteed finite and positive even for n_classes == 1).
    k1 = 1.5
    b = 0.75
    class_lengths = class_tf.sum(axis=1)
    nonzero_lengths = class_lengths[class_lengths > 0.0]
    avg_class_len = float(nonzero_lengths.mean()) if nonzero_lengths.size > 0 else 1.0

    class_df = (class_tf > 0.0).sum(axis=0).astype(np.float64)
    idf = np.log(1.0 + (n_classes - class_df + 0.5) / (class_df + 0.5))

    is_bigram = np.array([" " in term for term in vocab], dtype=bool)
    results: dict[int, tuple[list[str], str]] = {}

    for row_idx, cid in enumerate(cluster_ids):
        tf_row = class_tf[row_idx]
        if class_lengths[row_idx] <= 0.0:
            results[cid] = ([], "")
            continue

        len_norm = 1.0 - b + b * (class_lengths[row_idx] / avg_class_len)
        bm25_tf = (tf_row * (k1 + 1.0)) / (tf_row + k1 * len_norm)
        scores = bm25_tf * idf

        # Slight specificity preference for multi-comment bigrams so informative phrases
        # like "broken streetlight" or "drainage canal" lead over bare unigrams.
        support = class_doc_support[row_idx]
        bigram_boost = np.where(is_bigram & (support >= 2), 1.12, 1.0)
        scores = scores * bigram_boost

        candidates = [
            (str(vocab[col_idx]), float(scores[col_idx]))
            for col_idx in range(n_terms)
            if tf_row[col_idx] > 0.0 and scores[col_idx] > 0.0
        ]
        keywords = _select_mmr_phrases(
            candidates,
            top_n=config.max_keywords,
            diversity=config.mmr_diversity,
        )
        label = _compose_extractive_label(keywords, max_phrases=config.label_phrases)
        results[cid] = (keywords, label)

    return results


# --- Input validation & v1 contract payload builders ---


def _validate_actionable_comments(
    actionable_comments: Sequence[tuple[str, str]],
) -> list[tuple[str, str]]:
    if isinstance(actionable_comments, (str, bytes)):
        raise TopicInputError(
            "actionable_comments must be a sequence of (commentRef, text) pairs, not a bare string."
        )
    validated: list[tuple[str, str]] = []
    seen_refs: set[str] = set()
    for item in actionable_comments:
        if isinstance(item, (str, bytes)) or not isinstance(item, Sequence) or len(item) != 2:
            raise TopicInputError("Each entry in actionable_comments must be a (commentRef, text) pair.")
        ref, text = item[0], item[1]
        if not isinstance(ref, str) or not ref.strip():
            raise TopicInputError("Each commentRef must be a non-empty string.")
        if ref in seen_refs:
            raise TopicInputError(f"Duplicate commentRef in actionable_comments: {ref!r}")
        if not isinstance(text, str):
            raise TopicInputError(f"Comment text for {ref!r} must be a string.")
        seen_refs.add(ref)
        validated.append((ref, text))
    return validated


def _non_available_result(
    status: str,
    reason: str,
    unassigned_refs: list[str],
) -> dict[str, Any]:
    return {
        "status": status,
        "reason": reason,
        "overlappingAssignments": False,
        "items": [],
        "unassignedCommentRefs": list(unassigned_refs),
    }


# --- Public entry point ---


def discover_topics(
    actionable_comments: Sequence[tuple[str, str]],
    config: TopicConfig | None = None,
    embedder: EmbeddingProvider | None = None,
) -> dict[str, Any]:
    """Discover multilingual civic topics over actionable `(commentRef, text)` pairs.

    Returns a v1 `TopicAnalysis` dict strictly aligned with
    `components/chrome-extension/app/analysis-contract.ts`:
      - `status`: `"available"` | `"insufficient_input"` | `"failed"` | `"unavailable"`
      - `reason`: omitted when `"available"`, non-empty user-safe string otherwise
      - `overlappingAssignments`: `False`
      - `items`: `[{"topicId", "label", "keywords", "commentRefs"}, ...]`
      - `unassignedCommentRefs`: exact complement of assigned refs across all input refs
    """
    cfg = TopicConfig() if config is None else config
    if not isinstance(cfg, TopicConfig):
        raise TypeError("config must be a TopicConfig instance or None.")

    validated = _validate_actionable_comments(actionable_comments)
    all_refs = [ref for ref, _ in validated]
    ref_order = {ref: idx for idx, ref in enumerate(all_refs)}
    n_total = len(validated)

    # Gate 1: Empty input.
    if n_total == 0:
        return _non_available_result(
            "insufficient_input",
            f"No actionable comments available for topic modeling (0 actionable; minimum {cfg.min_actionable} required).",
            [],
        )

    # Gate 2: Raw actionable count below minimum threshold.
    if n_total < cfg.min_actionable:
        return _non_available_result(
            "insufficient_input",
            f"Too few actionable comments for topic modeling ({n_total} actionable; minimum {cfg.min_actionable} required).",
            all_refs,
        )

    # Deduplicate near-identical normalized texts while preserving every commentRef mapping.
    canonical_groups, unusable_refs = _deduplicate_actionable(validated, cfg)
    n_distinct = len(canonical_groups)

    # Gate 3: Distinct usable actionable count below minimum threshold.
    if n_distinct < cfg.min_actionable:
        return _non_available_result(
            "insufficient_input",
            (
                f"Too few distinct actionable comments for topic modeling "
                f"({n_distinct} distinct from {n_total} actionable; minimum {cfg.min_actionable} required)."
            ),
            all_refs,
        )

    # Gate 4: Embedding provider availability (fail closed).
    if embedder is None:
        return _non_available_result(
            "unavailable",
            "Topic modeling is unavailable because no local embedding provider is configured.",
            all_refs,
        )

    emb_texts = [group.embedding_text for group in canonical_groups]
    try:
        raw_embeddings = embedder.embed(emb_texts)
    except TopicModelUnavailableError as exc:
        reason = str(exc).strip() or "Topic embedding model is unavailable."
        return _non_available_result("unavailable", reason, all_refs)
    except Exception:
        return _non_available_result(
            "failed",
            "Topic modeling failed while generating comment embeddings.",
            all_refs,
        )

    try:
        embeddings = np.asarray(raw_embeddings, dtype=np.float64)
    except (TypeError, ValueError):
        return _non_available_result(
            "failed",
            "Topic modeling failed because the embedding provider returned an invalid matrix.",
            all_refs,
        )
    if (
        embeddings.ndim != 2
        or embeddings.shape[0] != n_distinct
        or embeddings.shape[1] == 0
        or not np.all(np.isfinite(embeddings))
    ):
        return _non_available_result(
            "failed",
            "Topic modeling failed because the embedding provider returned an invalid matrix.",
            all_refs,
        )

    unit_all, valid_mask = _l2_normalize_rows(embeddings)
    active_groups: list[_CanonicalGroup] = []
    unassigned_set: set[str] = set(unusable_refs)

    for idx, group in enumerate(canonical_groups):
        if valid_mask[idx]:
            active_groups.append(group)
        else:
            unassigned_set.update(group.member_refs)

    if len(active_groups) < cfg.min_actionable:
        return _non_available_result(
            "insufficient_input",
            (
                f"Too few embeddable distinct actionable comments for topic modeling "
                f"({len(active_groups)} usable from {n_total} actionable; minimum {cfg.min_actionable} required)."
            ),
            all_refs,
        )

    unit_active = unit_all[valid_mask]

    # Adaptive clustering (direct cosine HDBSCAN for 10 <= N < 30; UMAP/PCA + HDBSCAN for N >= 30).
    try:
        cluster_labels = _cluster_embeddings(unit_active, cfg)
    except Exception:
        return _non_available_result(
            "failed",
            "Topic modeling failed during clustering.",
            all_refs,
        )

    # Group active canonical records by cluster ID.
    cluster_indices: dict[int, list[int]] = {}
    for idx, label_val in enumerate(cluster_labels.tolist()):
        if label_val < 0:
            unassigned_set.update(active_groups[idx].member_refs)
        else:
            cluster_indices.setdefault(int(label_val), []).append(idx)

    # Post-clustering quality gate part A: boundary outlier pruning, size & coherence.
    coherent_clusters: dict[int, tuple[list[int], list[str], float]] = {}
    for cid, raw_indices in sorted(cluster_indices.items()):
        indices, pruned_indices = _prune_boundary_outliers(
            raw_indices,
            unit_active,
            min_coherence=cfg.min_coherence,
        )
        for p_idx in pruned_indices:
            unassigned_set.update(active_groups[p_idx].member_refs)

        member_refs: list[str] = []
        for g_idx in indices:
            member_refs.extend(active_groups[g_idx].member_refs)
        member_refs.sort(key=lambda r: ref_order[r])

        if len(indices) < cfg.min_cluster_size or len(member_refs) < cfg.min_cluster_size:
            unassigned_set.update(member_refs)
            continue

        coherence = _mean_pairwise_cosine(unit_active[indices])
        if coherence < cfg.min_coherence:
            unassigned_set.update(member_refs)
            continue

        coherent_clusters[cid] = (indices, member_refs, coherence)

    if not coherent_clusters:
        return _non_available_result(
            "insufficient_input",
            (
                f"No coherent topic clusters met quality thresholds across {n_total} "
                f"actionable comments ({len(active_groups)} distinct)."
            ),
            all_refs,
        )

    # Post-clustering quality gate part B: BM25 c-TF-IDF + MMR keywords (>= min_keywords).
    cluster_docs = {
        cid: [active_groups[g_idx].ctfidf_text for g_idx in indices]
        for cid, (indices, _, _) in coherent_clusters.items()
    }
    extracted = _extract_cluster_keywords(cluster_docs, cfg)

    accepted: list[tuple[list[str], float, str, list[str]]] = []
    for cid, (_, member_refs, coherence) in sorted(coherent_clusters.items()):
        keywords, label = extracted.get(cid, ([], ""))
        if len(keywords) < cfg.min_keywords or not label.strip():
            unassigned_set.update(member_refs)
            continue
        accepted.append((member_refs, coherence, label, keywords))

    if not accepted:
        return _non_available_result(
            "insufficient_input",
            (
                f"No topic clusters produced sufficient descriptive keywords across "
                f"{n_total} actionable comments ({len(active_groups)} distinct)."
            ),
            all_refs,
        )

    # Deterministic ordering: largest clusters first, tie-break by coherence, label, and refs.
    accepted.sort(
        key=lambda item: (-len(item[0]), -round(item[1], 9), item[2], tuple(item[0]))
    )

    if cfg.max_topics is not None and len(accepted) > cfg.max_topics:
        for overflow in accepted[cfg.max_topics :]:
            unassigned_set.update(overflow[0])
        accepted = accepted[: cfg.max_topics]

    items: list[dict[str, Any]] = []
    for rank, (member_refs, _, label, keywords) in enumerate(accepted, start=1):
        items.append(
            {
                "topicId": f"topic-{rank}",
                "label": label,
                "keywords": keywords,
                "commentRefs": member_refs,
            }
        )

    unassigned_refs = sorted(unassigned_set, key=lambda r: ref_order[r])

    return {
        "status": "available",
        "overlappingAssignments": False,
        "items": items,
        "unassignedCommentRefs": unassigned_refs,
    }
