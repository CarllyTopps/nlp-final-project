"""Deterministic, 100% offline synthetic unit tests for `civiclens_nlp.topics`.

ZERO network calls, ZERO live or restricted comments, ZERO edits to frozen EXP-10.
"""

from __future__ import annotations

import hashlib
import importlib
import sys
import types
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from civiclens_nlp.normalize import PLACEHOLDERS, normalize_and_scrub
from civiclens_nlp.topics import (
    CIVIC_BOILERPLATE_STOPWORDS,
    EmbeddingProvider,
    SentenceTransformerEmbedder,
    TopicConfig,
    TopicInputError,
    compute_adaptive_min_cluster_size,
    compute_model_dir_sha256,
    discover_topics,
    prepare_ctfidf_text,
    prepare_embedding_text,
)


def assert_valid_topic_analysis(
    result: dict[str, Any],
    input_refs: Sequence[str],
    *,
    expected_status: str,
    min_cluster_size: int = 3,
    min_keywords: int = 2,
) -> None:
    """Strict mirror of `analysis-contract.ts` v1 TopicAnalysis validation rules."""
    assert isinstance(result, dict)
    assert result["status"] == expected_status
    assert result["overlappingAssignments"] is False
    assert isinstance(result["items"], list)
    assert isinstance(result["unassignedCommentRefs"], list)

    input_ref_set = set(input_refs)
    assert len(input_ref_set) == len(input_refs)

    if expected_status != "available":
        assert result["items"] == []
        assert isinstance(result.get("reason"), str) and result["reason"].strip()
        assert len(result["unassignedCommentRefs"]) == len(set(result["unassignedCommentRefs"]))
        assert set(result["unassignedCommentRefs"]) == input_ref_set
        assert result["unassignedCommentRefs"] == list(input_refs)
        return

    assert "reason" not in result
    assert len(result["items"]) >= 1

    topic_ids: set[str] = set()
    assigned_refs: list[str] = []
    for item in result["items"]:
        assert isinstance(item["topicId"], str) and item["topicId"].strip()
        assert item["topicId"] not in topic_ids
        topic_ids.add(item["topicId"])

        assert isinstance(item["label"], str) and item["label"].strip()
        assert isinstance(item["keywords"], list) and len(item["keywords"]) >= min_keywords
        assert all(isinstance(kw, str) and kw.strip() for kw in item["keywords"])

        refs = item["commentRefs"]
        assert isinstance(refs, list) and len(refs) >= min_cluster_size
        assert len(refs) == len(set(refs))
        assigned_refs.extend(refs)

    unassigned = result["unassignedCommentRefs"]
    assert len(unassigned) == len(set(unassigned))
    assigned_set = set(assigned_refs)
    unassigned_set = set(unassigned)

    # Exact non-overlapping partition across all actionable input refs.
    assert len(assigned_refs) == len(assigned_set)
    assert assigned_set.isdisjoint(unassigned_set)
    assert assigned_set | unassigned_set == input_ref_set


def _deterministic_unit_vector(seed_text: str, dim: int) -> np.ndarray:
    digest = hashlib.sha256(seed_text.encode("utf-8")).digest()
    seed = int.from_bytes(digest[:8], "little")
    rng = np.random.default_rng(seed)
    vec = rng.normal(0.0, 1.0, size=dim)
    return vec / np.linalg.norm(vec)


class SyntheticCivicEmbedder:
    """Offline deterministic EmbeddingProvider mapping bilingual themes to dense vectors."""

    _CONCEPT_CUES: tuple[tuple[str, ...], ...] = (
        ("drainage", "flood", "flooding", "baha", "bumabaha", "kanal", "canal", "culvert", "barado", "baradong", "ulan"),
        ("streetlight", "streetlights", "ilaw", "poste", "lamp", "madilim", "dark", "busted", "pundido", "bulb"),
        ("garbage", "basura", "trash", "waste", "koleksyon", "hakot", "dumpster", "sanitation", "truck"),
    )

    def __init__(self, dim: int = 128, jitter_scale: float = 0.25) -> None:
        self.dim = dim
        self.jitter_scale = jitter_scale
        self.call_count = 0
        self.last_texts: list[str] = []

    def embed(self, texts: Sequence[str]) -> np.ndarray:
        self.call_count += 1
        self.last_texts = list(texts)
        rows: list[np.ndarray] = []
        for text in texts:
            lowered = text.lower()
            matched: list[int] = [
                idx
                for idx, cues in enumerate(self._CONCEPT_CUES)
                if any(cue in lowered for cue in cues)
            ]
            if matched:
                base = np.zeros(self.dim, dtype=np.float64)
                for idx in matched:
                    base[idx] += 1.0
                jitter = _deterministic_unit_vector(f"jitter::{text}", self.dim)
                jitter[: len(self._CONCEPT_CUES)] = 0.0
                vec = base + self.jitter_scale * jitter
            else:
                # Outliers get deterministic isotropic vectors orthogonal to concept axes.
                vec = _deterministic_unit_vector(f"outlier::{text}", self.dim)
                vec[: len(self._CONCEPT_CUES)] = 0.0
            rows.append(vec / np.linalg.norm(vec))
        return np.vstack(rows)


class RandomIsotropicEmbedder:
    """Deterministic isotropic random embedder simulating incoherent / unclusterable input."""

    def __init__(self, dim: int = 128, seed: int = 99) -> None:
        self.dim = dim
        self.seed = seed

    def embed(self, texts: Sequence[str]) -> np.ndarray:
        rng = np.random.default_rng(self.seed)
        mat = rng.normal(0.0, 1.0, size=(len(texts), self.dim))
        return mat / np.linalg.norm(mat, axis=1, keepdims=True)


def _bilingual_drainage_comments(count: int, prefix: str = "dr") -> list[tuple[str, str]]:
    templates = [
        "Mayor Sir Ma'am please paki-clear po ang baradong kanal sa Zone 1 bumabaha tuwing ulan! https://example.invalid/d1 @lgu_admin",
        "Sana ma-repair ang drainage canal near public market because flooding blocks commuters every storm. Salamat po!",
        "Please unclog the culvert drainage along Mabini highway, grabe ang baha kapag malakas ang ulan 09171234567.",
        "Paki-inspect po ang baradong kanal at drainage pipe sa kanto, bumabaha po sa sidewalk desk@example.invalid.",
        "Kindly dredge the flooded drainage canal beside the elementary gate ref 202699 Mayor Juan Santos.",
        "Sana mag-clear po ng drainage canal sa purok tres para hindi na bumabaha ang kalsada.",
        "Please fix the blocked storm drainage culvert near the overpass, flood water reaches knees.",
        "Paki-repair po ang sirang kanal at drainage grate sa palengke, laging baha tuwing ulan.",
        "Kindly clear silt from the clogged drainage canal along zone four before typhoon season.",
        "Sana i-clear ang baradong drainage at culvert sa harap ng chapel dahil malalim ang baha.",
    ]
    return [(f"{prefix}_{i+1}", templates[i]) for i in range(count)]


def _bilingual_streetlight_comments(count: int, prefix: str = "sl") -> list[tuple[str, str]]:
    templates = [
        "Please paki-repair po ang busted streetlight sa kanto, sobrang madilim sa gabi! Salamat po Sir!",
        "Sana mag-install ng bagong streetlight lamp sa footbridge dahil dark and unsafe for pedestrians.",
        "Kindly replace the broken streetlight bulb along Bonifacio road, ilang linggo nang pundido ang ilaw.",
        "Paki-replace po ang pundido na ilaw sa poste malapit sa terminal, sobrang madilim po Ma'am.",
        "Please restore the broken streetlight along zone two alley, completely dark after sunset https://example.invalid/l5.",
        "Sana i-fix ang sirang streetlight sa kanto ng eskwelahan, madilim ang daan ng mga estudyante.",
        "Kindly repair the busted lamp post streetlight near the bridge ramp, pundido lahat ng ilaw.",
        "Paki-check po ang streetlight sa plaza perimeter, sobrang dark at walang ilaw ang poste.",
        "Please replace the damaged streetlight fixture along the main avenue, madilim para sa commuters.",
        "Sana ma-replace na ang pundido na streetlight bulb sa purok dos para maliwanag sa gabi.",
    ]
    return [(f"{prefix}_{i+1}", templates[i]) for i in range(count)]


def _bilingual_garbage_comments(count: int, prefix: str = "gb") -> list[tuple[str, str]]:
    templates = [
        "Please paki-schedule ang garbage truck collection sa Zone 5, tambak na ang basura sa kanto!",
        "Sana mag-deploy ng dagdag na waste collection truck para sa hakot ng basura tuwing Martes.",
        "Kindly improve garbage pickup sanitation along the market alley, overflowing dumpster attracts pests.",
        "Paki-collect po ang nakatambak na basura sa kanto ng sitio, dalawang linggo nang walang hakot.",
        "Please send the garbage truck for regular waste collection near the covered court.",
        "Sana i-collect ang mga sako ng basura sa palengke dumpster bago mangamoy sa kalsada.",
        "Kindly assign a sanitation truck for morning garbage collection in purok uno.",
        "Paki-dispatch po ang koleksyon ng basura sa highway corner, puno na ang trash bins.",
        "Please enforce daily waste collection schedule for residential garbage pickup.",
        "Sana pag-collect ng basura sa barangay road ay mas maaga para malinis ang sanitation.",
    ]
    return [(f"{prefix}_{i+1}", templates[i]) for i in range(count)]


def _outlier_comments(count: int, prefix: str = "out") -> list[tuple[str, str]]:
    templates = [
        "Please repaint the faded chess tables inside the heritage museum courtyard.",
        "Kindly extend free wifi bandwidth hours at the municipal library reading hall.",
        "Please prune the tall acacia branches overhanging the plaza flagpole monument.",
        "Kindly calibrate the digital weighing scales at the weekend fish port auction.",
        "Please install bicycle parking racks outside the community sports gymnasium.",
        "Kindly publish Braille transit maps for the commuter ferry pier terminal.",
    ]
    return [(f"{prefix}_{i+1}", templates[i]) for i in range(count)]


# --- Gate & threshold tests ---


def test_n_zero_returns_insufficient_input() -> None:
    embedder = SyntheticCivicEmbedder()
    assert isinstance(embedder, EmbeddingProvider)

    result = discover_topics([], embedder=embedder)
    assert_valid_topic_analysis(result, [], expected_status="insufficient_input")
    assert "0" in result["reason"]
    assert "10" in result["reason"]
    assert embedder.call_count == 0


@pytest.mark.parametrize("n_comments", [1, 5, 9])
def test_n_below_min_actionable_returns_insufficient_input(n_comments: int) -> None:
    embedder = SyntheticCivicEmbedder()
    comments = _bilingual_drainage_comments(n_comments)
    refs = [ref for ref, _ in comments]

    result = discover_topics(comments, embedder=embedder)
    assert_valid_topic_analysis(result, refs, expected_status="insufficient_input")
    assert str(n_comments) in result["reason"]
    assert "10" in result["reason"]
    assert embedder.call_count == 0


def test_near_duplicate_spam_below_distinct_minimum_returns_insufficient_input() -> None:
    embedder = SyntheticCivicEmbedder()
    comments = [
        (f"dup_{i}", f"Please paki-clear po ang baradong kanal sa Zone 1!!! https://example.invalid/{i} @u{i}")
        for i in range(8)
    ] + [
        (
            "near_1",
            "Please kindly repair the broken streetlight lamp post along the main public market road right away",
        ),
        (
            "near_2",
            "Please kindly repair the broken streetlight lamp post along the main public market road right now",
        ),
        ("uniq_1", "Kindly extend clinic hours at the rural health center on Saturdays."),
        ("uniq_2", "Please add pedestrian crossing guards beside the public elementary gate."),
    ]
    refs = [ref for ref, _ in comments]

    result = discover_topics(comments, embedder=embedder)
    assert_valid_topic_analysis(result, refs, expected_status="insufficient_input")
    assert "distinct" in result["reason"].lower()
    assert "12" in result["reason"]
    assert embedder.call_count == 0


# --- Adaptive clustering tests (10 <= N < 30 and N >= 30) ---


def test_small_batch_10_to_29_bilingual_clusters_exact_partition_and_determinism() -> None:
    embedder = SyntheticCivicEmbedder()
    comments = (
        _bilingual_drainage_comments(5, prefix="dr")
        + _bilingual_streetlight_comments(5, prefix="sl")
        + _outlier_comments(4, prefix="out")
    )
    refs = [ref for ref, _ in comments]

    result_1 = discover_topics(comments, embedder=embedder)
    result_2 = discover_topics(comments, embedder=embedder)

    assert_valid_topic_analysis(result_1, refs, expected_status="available")
    assert result_1 == result_2  # Bit-identical deterministic output across repeated calls.
    assert len(result_1["items"]) == 2
    assert embedder.call_count == 2  # One embed() call per discover_topics() run.

    # Noise outliers must stay in unassignedCommentRefs.
    outlier_refs = {f"out_{i}" for i in range(1, 5)}
    assert outlier_refs.issubset(set(result_1["unassignedCommentRefs"]))

    # Verify both bilingual clusters are separated cleanly.
    topic_ref_sets = [set(item["commentRefs"]) for item in result_1["items"]]
    assert {f"dr_{i}" for i in range(1, 6)} in topic_ref_sets
    assert {f"sl_{i}" for i in range(1, 6)} in topic_ref_sets

    # Verify zero PII placeholders, redacted PII, or civic boilerplate in keywords/labels.
    forbidden_boilerplate = {"please", "sana", "paki", "mayor", "sir", "maam", "ma'am", "salamat", "po"}
    for item in result_1["items"]:
        assert " · " in item["label"]
        combined_tokens = set(item["label"].lower().split()) | {
            tok for kw in item["keywords"] for tok in kw.lower().split()
        }
        assert combined_tokens.isdisjoint(forbidden_boilerplate)
        assert combined_tokens.isdisjoint(CIVIC_BOILERPLATE_STOPWORDS)
        for placeholder in PLACEHOLDERS:
            assert placeholder not in item["label"]
            assert all(placeholder not in kw for kw in item["keywords"])
        for leaked_pii in ("example.invalid", "lgu_admin", "09171234567", "202699", "juan santos"):
            assert leaked_pii not in item["label"].lower()
            assert all(leaked_pii not in kw.lower() for kw in item["keywords"])


def test_duplicate_comments_map_cleanly_to_parent_topic_with_exact_partition() -> None:
    embedder = SyntheticCivicEmbedder()
    base_comments = (
        _bilingual_drainage_comments(5, prefix="dr")
        + _bilingual_streetlight_comments(5, prefix="sl")
        + _outlier_comments(3, prefix="out")
    )
    # Add exact placeholder-stripped duplicates for dr_2 and sl_1 (varying casing/punctuation/URLs).
    comments = base_comments + [
        (
            "dr_dup",
            "SANA ma-repair ang drainage canal near public market because flooding blocks commuters every storm!!! https://example.invalid/dup",
        ),
        (
            "sl_dup",
            "PLEASE paki-repair po ang busted streetlight sa kanto sobrang madilim sa gabi salamat po sir @lgu_dup",
        ),
    ]
    refs = [ref for ref, _ in comments]

    result = discover_topics(comments, embedder=embedder)
    assert_valid_topic_analysis(result, refs, expected_status="available")

    # Embedder received only the 13 distinct canonical texts, yet all 15 refs are partitioned.
    assert len(embedder.last_texts) == 13
    ref_to_topic = {
        ref: item["topicId"]
        for item in result["items"]
        for ref in item["commentRefs"]
    }
    assert ref_to_topic["dr_dup"] == ref_to_topic["dr_2"]
    assert ref_to_topic["sl_dup"] == ref_to_topic["sl_1"]


def test_large_batch_30_plus_pca_fallback_bilingual_clusters_and_determinism() -> None:
    embedder = SyntheticCivicEmbedder()
    comments = (
        _bilingual_drainage_comments(10, prefix="dr")
        + _bilingual_streetlight_comments(10, prefix="sl")
        + _bilingual_garbage_comments(10, prefix="gb")
        + _outlier_comments(6, prefix="out")
    )
    refs = [ref for ref, _ in comments]
    assert len(comments) == 36

    result_1 = discover_topics(comments, embedder=embedder)
    result_2 = discover_topics(comments, embedder=embedder)

    assert_valid_topic_analysis(result_1, refs, expected_status="available")
    assert result_1 == result_2
    assert len(result_1["items"]) == 3

    topic_ref_sets = [set(item["commentRefs"]) for item in result_1["items"]]
    assert {f"dr_{i}" for i in range(1, 11)} in topic_ref_sets
    assert {f"sl_{i}" for i in range(1, 11)} in topic_ref_sets
    assert {f"gb_{i}" for i in range(1, 11)} in topic_ref_sets
    assert set(result_1["unassignedCommentRefs"]) == {f"out_{i}" for i in range(1, 7)}


def test_large_batch_30_plus_uses_deterministic_umap_when_installed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    recorded_kwargs: dict[str, Any] = {}

    class FakeUMAP:
        def __init__(self, **kwargs: Any) -> None:
            recorded_kwargs.update(kwargs)

        def fit_transform(self, x: np.ndarray) -> np.ndarray:
            # Deterministic unimodal manifold projection mimicking UMAP min_dist=0.0.
            n_comp = int(recorded_kwargs["n_components"])
            proj = np.zeros((x.shape[0], n_comp), dtype=np.float64)
            counts_by_axis = [0, 0, 0]
            for row_idx in range(x.shape[0]):
                top_axis = int(np.argmax(np.abs(x[row_idx, :3])))
                if float(x[row_idx, top_axis]) >= 0.5:
                    k = counts_by_axis[top_axis]
                    counts_by_axis[top_axis] += 1
                    proj[row_idx, top_axis] = 5.0
                    # Evenly spaced points on a tiny tight ring around the cluster centroid.
                    theta = (2.0 * np.pi * k) / 10.0
                    proj[row_idx, 3] = 0.05 * np.cos(theta)
                    if n_comp > 4:
                        proj[row_idx, 4] = 0.05 * np.sin(theta)
                else:
                    # Distinct widely separated outlier coordinates.
                    angle = (row_idx + 1) * 1.1
                    proj[row_idx, 3] = 4.0 * np.cos(angle)
                    if n_comp > 4:
                        proj[row_idx, 4] = 4.0 * np.sin(angle)
            return proj

    fake_umap_mod = types.ModuleType("umap")
    fake_umap_mod.UMAP = FakeUMAP  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "umap", fake_umap_mod)

    embedder = SyntheticCivicEmbedder()
    comments = (
        _bilingual_drainage_comments(10, prefix="dr")
        + _bilingual_streetlight_comments(10, prefix="sl")
        + _bilingual_garbage_comments(10, prefix="gb")
        + _outlier_comments(6, prefix="out")
    )
    refs = [ref for ref, _ in comments]

    result = discover_topics(comments, embedder=embedder)
    assert_valid_topic_analysis(result, refs, expected_status="available")
    assert recorded_kwargs["metric"] == "cosine"
    assert recorded_kwargs["random_state"] == 42
    assert recorded_kwargs["n_jobs"] == 1
    assert len(result["items"]) == 3


def test_adaptive_min_cluster_size_scaling() -> None:
    cfg = TopicConfig()
    assert compute_adaptive_min_cluster_size(10, cfg) == 3
    assert compute_adaptive_min_cluster_size(29, cfg) == 3
    assert compute_adaptive_min_cluster_size(30, cfg) == 3
    assert compute_adaptive_min_cluster_size(60, cfg) == 3
    assert compute_adaptive_min_cluster_size(100, cfg) == 5
    assert compute_adaptive_min_cluster_size(200, cfg) == 10
    assert compute_adaptive_min_cluster_size(350, cfg) == 10


def test_single_coherent_topic_recovers_via_single_cluster_fallback() -> None:
    embedder = SyntheticCivicEmbedder()
    comments = _bilingual_drainage_comments(8, prefix="dr") + _outlier_comments(4, prefix="out")
    refs = [ref for ref, _ in comments]

    result = discover_topics(comments, embedder=embedder)
    assert_valid_topic_analysis(result, refs, expected_status="available")
    assert len(result["items"]) == 1
    assert {f"dr_{i}" for i in range(1, 9)}.issubset(set(result["items"][0]["commentRefs"]))
    assert {f"out_{i}" for i in range(1, 5)}.issubset(set(result["unassignedCommentRefs"]))


# --- Quality gates (coherence & keywords) ---


@pytest.mark.parametrize("n_comments", [15, 36])
def test_incoherent_random_embeddings_fail_coherence_gate_honestly(n_comments: int) -> None:
    embedder = RandomIsotropicEmbedder(dim=128, seed=2026)
    comments = [
        (f"rand_{i}", f"Please inspect synthetic municipal concern alpha{i} beta{i} in zone {i}.")
        for i in range(n_comments)
    ]
    refs = [ref for ref, _ in comments]

    result = discover_topics(comments, embedder=embedder)
    assert_valid_topic_analysis(result, refs, expected_status="insufficient_input")
    assert "coherent" in result["reason"].lower()


def test_boilerplate_only_cluster_fails_keyword_quality_gate() -> None:
    class TightConstantEmbedder:
        def embed(self, texts: Sequence[str]) -> np.ndarray:
            # All embeddings are highly coherent (>0.99 cosine), testing the keyword gate alone.
            base = np.zeros((len(texts), 16), dtype=np.float64)
            base[:, 0] = 1.0
            for i in range(len(texts)):
                base[i, (i % 15) + 1] = 0.02
            return base

    comments = [
        ("bp_1", "Please Mayor Sir Ma'am sana po salamat po https://example.invalid/1"),
        ("bp_2", "Kindly admin boss po pakiusap sana po thanks @lgu_page"),
        ("bp_3", "Salamat po mayor kapitan kagawad urgent concern po talaga"),
        ("bp_4", "Please po sir maam pakitulong po sana sa opisina ninyo"),
        ("bp_5", "Good morning po mayor salamat po sa lgu team"),
        ("bp_6", "Pls po admin boss pakiusap po salamat talaga"),
        ("bp_7", "Hi po sir ma'am request lang po sana sa munisipyo"),
        ("bp_8", "Thank you po governor congressman honorable officials"),
        ("bp_9", "Pakiasikaso po sana boss admin maraming salamat po"),
        ("bp_10", "Urgent appeal po sa gobyerno sana po tulungan kami"),
    ]
    refs = [ref for ref, _ in comments]

    result = discover_topics(comments, embedder=TightConstantEmbedder())
    assert_valid_topic_analysis(result, refs, expected_status="insufficient_input")
    assert "keyword" in result["reason"].lower()


def test_unusable_placeholder_only_comment_stays_in_unassigned_partition() -> None:
    embedder = SyntheticCivicEmbedder()
    comments = (
        _bilingual_drainage_comments(5, prefix="dr")
        + _bilingual_streetlight_comments(5, prefix="sl")
        + [("ph_only", "https://example.invalid/only @lgu_admin 09171234567")]
    )
    refs = [ref for ref, _ in comments]

    result = discover_topics(comments, embedder=embedder)
    assert_valid_topic_analysis(result, refs, expected_status="available")
    assert "ph_only" in result["unassignedCommentRefs"]


# --- Dual-text Taglish/Filipino/English preprocessing tests ---


def test_dual_text_preprocessing_strips_placeholders_and_normalizes_taglish_prefixes() -> None:
    raw = (
        "Mayor Juan Santos, please paki-repair, mag-install, nag-flood, pag-collect, "
        "ipa-tow, i-clear, ma-resolve, na-damage po ang baradong kanal sa Ma'am! "
        "Send desk@example.invalid https://example.invalid/case/202699 @admin_user 0917-555-0199"
    )
    emb_text = prepare_embedding_text(raw, already_normalized=False)
    for ph in PLACEHOLDERS:
        assert ph not in emb_text
    assert "example.invalid" not in emb_text
    assert "0917-555-0199" not in emb_text
    assert "Juan Santos" not in emb_text
    # Parity with pre-normalized input.
    assert prepare_embedding_text(normalize_and_scrub(raw), already_normalized=True) == emb_text

    ctfidf = prepare_ctfidf_text(raw, already_normalized=False)
    tokens = set(ctfidf.split())
    # Taglish prefixes stripped cleanly to root terms.
    for expected_root in ("repair", "install", "flood", "collect", "tow", "clear", "resolve", "damage", "baradong", "kanal"):
        assert expected_root in tokens
    # Placeholders, Taglish prefixes, Tagalog function words, and civic boilerplate excluded.
    for banned in ("please", "paki", "mag", "nag", "pag", "ipa", "mayor", "sir", "maam", "ma'am", "po", "ang", "sa", "url", "user", "email", "phone", "num", "name"):
        assert banned not in tokens


# --- Fail-closed unavailable & runtime failure tests ---


def test_none_embedder_fails_closed_unavailable() -> None:
    comments = _bilingual_drainage_comments(5, prefix="dr") + _bilingual_streetlight_comments(5, prefix="sl")
    refs = [ref for ref, _ in comments]

    result = discover_topics(comments, embedder=None)
    assert_valid_topic_analysis(result, refs, expected_status="unavailable")


def test_sentence_transformer_embedder_missing_dir_fails_closed_without_path_leak(
    tmp_path: Path,
) -> None:
    missing_dir = tmp_path / "secret_machine_dir" / "missing_encoder"
    embedder = SentenceTransformerEmbedder(missing_dir, local_files_only=True)
    comments = _bilingual_drainage_comments(5, prefix="dr") + _bilingual_streetlight_comments(5, prefix="sl")
    refs = [ref for ref, _ in comments]

    result = discover_topics(comments, embedder=embedder)
    assert_valid_topic_analysis(result, refs, expected_status="unavailable")
    assert str(tmp_path) not in result["reason"]
    assert "secret_machine_dir" not in result["reason"]


def test_sentence_transformer_embedder_sha256_mismatch_and_missing_package_fail_closed(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    model_dir = tmp_path / "local_st_model"
    model_dir.mkdir()
    (model_dir / "config.json").write_text('{"model_type": "synthetic"}', encoding="utf-8")
    (model_dir / "weights.bin").write_bytes(b"synthetic-weights-bytes")

    valid_sha = compute_model_dir_sha256(model_dir)
    comments = _bilingual_drainage_comments(5, prefix="dr") + _bilingual_streetlight_comments(5, prefix="sl")
    refs = [ref for ref, _ in comments]

    # 1. Wrong SHA-256 digest fails closed.
    bad_sha_embedder = SentenceTransformerEmbedder(
        model_dir,
        expected_sha256="0" * 64,
        local_files_only=True,
    )
    res_bad_sha = discover_topics(comments, embedder=bad_sha_embedder)
    assert_valid_topic_analysis(res_bad_sha, refs, expected_status="unavailable")
    assert "sha-256" in res_bad_sha["reason"].lower()

    # 2. Missing optional sentence-transformers dependency fails closed.
    real_import = importlib.import_module

    def _block_st(name: str, package: str | None = None) -> Any:
        if name == "sentence_transformers":
            raise ModuleNotFoundError("No module named 'sentence_transformers'")
        return real_import(name, package)

    monkeypatch.setattr(importlib, "import_module", _block_st)
    missing_pkg_embedder = SentenceTransformerEmbedder(
        model_dir,
        expected_sha256=valid_sha,
        local_files_only=True,
    )
    res_missing_pkg = discover_topics(comments, embedder=missing_pkg_embedder)
    assert_valid_topic_analysis(res_missing_pkg, refs, expected_status="unavailable")
    assert "sentence-transformers" in res_missing_pkg["reason"].lower()


def test_sentence_transformer_embedder_loads_verified_local_model_when_available(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    model_dir = tmp_path / "verified_local_st"
    model_dir.mkdir()
    (model_dir / "config.json").write_text('{"synthetic": true}', encoding="utf-8")
    valid_sha = compute_model_dir_sha256(model_dir)

    init_calls: list[dict[str, Any]] = []
    backing = SyntheticCivicEmbedder()

    class FakeSentenceTransformer:
        def __init__(self, path_str: str, **kwargs: Any) -> None:
            init_calls.append({"path": path_str, **kwargs})

        def encode(self, texts: list[str], **_kwargs: Any) -> np.ndarray:
            return backing.embed(texts)

    fake_st_mod = types.ModuleType("sentence_transformers")
    fake_st_mod.SentenceTransformer = FakeSentenceTransformer  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "sentence_transformers", fake_st_mod)

    embedder = SentenceTransformerEmbedder(
        model_dir,
        expected_sha256=valid_sha,
        local_files_only=True,
    )
    comments = (
        _bilingual_drainage_comments(5, prefix="dr")
        + _bilingual_streetlight_comments(5, prefix="sl")
        + _outlier_comments(2, prefix="out")
    )
    refs = [ref for ref, _ in comments]

    result = discover_topics(comments, embedder=embedder)
    assert_valid_topic_analysis(result, refs, expected_status="available")
    assert len(init_calls) == 1
    assert init_calls[0]["local_files_only"] is True
    assert len(result["items"]) == 2


def test_embedder_runtime_failure_and_invalid_matrix_return_failed() -> None:
    comments = _bilingual_drainage_comments(5, prefix="dr") + _bilingual_streetlight_comments(5, prefix="sl")
    refs = [ref for ref, _ in comments]

    class ExplodingEmbedder:
        def embed(self, texts: Sequence[str]) -> np.ndarray:
            raise RuntimeError("sensitive internal traceback detail")

    res_err = discover_topics(comments, embedder=ExplodingEmbedder())
    assert_valid_topic_analysis(res_err, refs, expected_status="failed")
    assert "sensitive internal" not in res_err["reason"]

    class NanEmbedder:
        def embed(self, texts: Sequence[str]) -> np.ndarray:
            out = np.ones((len(texts), 8), dtype=np.float64)
            out[0, 0] = np.nan
            return out

    res_nan = discover_topics(comments, embedder=NanEmbedder())
    assert_valid_topic_analysis(res_nan, refs, expected_status="failed")

    class NonNumericEmbedder:
        def embed(self, texts: Sequence[str]) -> Any:
            return [["bad", "type"] for _ in texts]

    res_bad = discover_topics(comments, embedder=NonNumericEmbedder())
    assert_valid_topic_analysis(res_bad, refs, expected_status="failed")


def test_sentence_transformer_embedder_empty_dir_fails_closed(tmp_path: Path) -> None:
    empty_dir = tmp_path / "empty_model_dir"
    empty_dir.mkdir()
    embedder = SentenceTransformerEmbedder(empty_dir, local_files_only=True)
    comments = _bilingual_drainage_comments(5, prefix="dr") + _bilingual_streetlight_comments(5, prefix="sl")
    refs = [ref for ref, _ in comments]

    result = discover_topics(comments, embedder=embedder)
    assert_valid_topic_analysis(result, refs, expected_status="unavailable")
    assert str(tmp_path) not in result["reason"]


# --- Input & config validation tests ---


def test_input_and_config_validation() -> None:
    with pytest.raises(TopicInputError):
        discover_topics("not a list of pairs")  # type: ignore[arg-type]
    with pytest.raises(TopicInputError):
        discover_topics([("c1", "one"), ("c1", "duplicate ref")])
    with pytest.raises(TopicInputError):
        discover_topics([("   ", "blank ref")])
    with pytest.raises(TopicInputError):
        discover_topics([("c1", 123)])  # type: ignore[list-item]
    with pytest.raises(ValueError):
        TopicConfig(min_actionable=2, min_cluster_size=3)
    with pytest.raises(ValueError):
        TopicConfig(min_coherence=1.5)
    with pytest.raises(ValueError):
        SentenceTransformerEmbedder("model_dir", expected_sha256="not-a-valid-sha256")
