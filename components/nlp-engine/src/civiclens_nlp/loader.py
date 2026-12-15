"""Safe in-memory ZIP and external-directory dataset loader with hard test-split lock."""

from __future__ import annotations

import hashlib
import io
import json
import stat
import zipfile
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any

import pandas as pd

from .schema import (
    ALLOWED_TEXT_COL,
    ID_COL,
    LABEL_COL,
    POS_LABEL,
    SchemaError,
    parse_binary_labels,
    validate_contract_columns,
)

REQUIRED_FILES: frozenset[str] = frozenset(
    {
        "train_natural.csv",
        "train_balanced.csv",
        "dev.csv",
        "test.csv",
        "manifest.json",
    }
)
OPTIONAL_FILES: frozenset[str] = frozenset({"README.md", "load_example.py"})
ALLOWED_FILENAMES: frozenset[str] = REQUIRED_FILES | OPTIONAL_FILES
DEFAULT_MAX_UNCOMPRESSED_BYTES: int = 256 * 1024 * 1024  # 256 MiB ZIP expansion guard

# Documented upstream reference digests for edisonmalasan/nlp-data.
UPSTREAM_PINNED_COMMIT: str = "d81a00bff12c14c3b5943aaca733adf3e87b51cd"
UPSTREAM_D81A00B_DATASET_V2_LF_SHA256: str = (
    "0e79993b98be8bb4e603b56e16bf426184929843553cc1854eba2ffae2ba4d22"
)
UPSTREAM_D81A00B_DATASET_V2_CRLF_SHA256: str = (
    "c2f37240374db831a915c1f11432d836d4d868ad76c3330d68e36a88d081dd29"
)
UPSTREAM_6193B4D_DATASET_V2_CRLF_SHA256: str = (
    "addafed05d139bb21d0281972e3fb32645233e44a6e3d0c6aca416adf8083c6b"
)
UPSTREAM_D81A00B_MEMBER_SHA256: dict[str, str] = {
    "train_natural.csv": "5403b9f59b725e094726f95ca8fa1bd2a833a5fe6f7ce9fe389b9ea9c624a7b9",
    "train_balanced.csv": "e1f63c2145ee2228bad37600c44b769d93ff551c5c0fa675b3a829889a102921",
    "dev.csv": "7263a90c62b5d44263140919b172ad760ca73e4ab4d4c910b0756b3e4f5cb41c",
    "test.csv": "55de8e947a1591f6ae6d8cbf1c620ba6b9be3e1fe4cc92f4c20a00a69c31d748",
}


class LoaderError(ValueError):
    """Base error for dataset loading, archive safety, or manifest failures."""


class UnsafeArchiveError(LoaderError):
    """Raised when a ZIP archive contains path traversal, symlinks, or ambiguous entries."""


class ChecksumMismatchError(LoaderError):
    """Raised when an archive or file digest fails an explicit SHA-256 expectation."""


class ManifestError(LoaderError):
    """Raised when `manifest.json` is malformed or contradicts CSV counts/encoding."""


class TestSplitLockedError(PermissionError):
    """Raised when `test.csv` is accessed while the test-set lock is active."""

    __test__ = False


def sha256_bytes(data: bytes) -> str:
    """Return lowercase hexadecimal SHA-256 digest of `data`."""
    return hashlib.sha256(data).hexdigest()


def to_lf_bytes(data: bytes) -> bytes:
    """Normalize CRLF line endings to LF without altering UTF-8 content."""
    return data.replace(b"\r\n", b"\n")


@dataclass(frozen=True)
class MemberDigest:
    """Byte length and SHA-256 digests for one dataset member file."""

    filename: str
    size_bytes: int
    raw_sha256: str
    lf_sha256: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "filename": self.filename,
            "size_bytes": self.size_bytes,
            "raw_sha256": self.raw_sha256,
            "lf_sha256": self.lf_sha256,
        }


@dataclass(frozen=True)
class DatasetProvenance:
    """Cryptographic and manifest provenance recorded for a loaded bundle."""

    source_kind: str
    archive_sha256: str | None
    archive_size_bytes: int | None
    member_digests: dict[str, MemberDigest]
    manifest: dict[str, Any]
    manifest_source_sha256: str
    upstream_d81a00b_csv_match: bool
    stale_manifest_source_sha256: bool
    stale_manifest_reason: str | None
    manifest_mismatches: tuple[str, ...] = field(default_factory=tuple)

    def to_dict(self) -> dict[str, Any]:
        return {
            "source_kind": self.source_kind,
            "archive_sha256": self.archive_sha256,
            "archive_size_bytes": self.archive_size_bytes,
            "member_digests": {k: v.to_dict() for k, v in sorted(self.member_digests.items())},
            "manifest_seed": self.manifest.get("seed"),
            "manifest_authoritative": self.manifest.get("authoritative"),
            "manifest_source": self.manifest.get("source"),
            "manifest_source_sha256": self.manifest_source_sha256,
            "upstream_pinned_commit": UPSTREAM_PINNED_COMMIT,
            "upstream_d81a00b_dataset_v2_lf_sha256": UPSTREAM_D81A00B_DATASET_V2_LF_SHA256,
            "upstream_d81a00b_csv_match": self.upstream_d81a00b_csv_match,
            "stale_manifest_source_sha256": self.stale_manifest_source_sha256,
            "stale_manifest_reason": self.stale_manifest_reason,
            "manifest_mismatches": list(self.manifest_mismatches),
        }


class DatasetBundle:
    """In-memory container for the v2 training views with a hard `test.csv` lock."""

    def __init__(
        self,
        *,
        train_natural: pd.DataFrame,
        train_balanced: pd.DataFrame,
        dev: pd.DataFrame,
        test: pd.DataFrame | None,
        allow_test: bool,
        provenance: DatasetProvenance,
    ) -> None:
        self.train_natural = train_natural
        self.train_balanced = train_balanced
        self.dev = dev
        self._test = test
        self._allow_test = allow_test
        self.provenance = provenance

    @property
    def allow_test(self) -> bool:
        return self._allow_test

    @property
    def test(self) -> pd.DataFrame:
        if not self._allow_test or self._test is None:
            raise TestSplitLockedError(
                "test.csv is locked (allow_test=False). Do not access test.csv "
                "during model development, tuning, or exploratory baselines."
            )
        return self._test

    def get_train_view(self, view_name: str) -> pd.DataFrame:
        if view_name == "train_balanced":
            return self.train_balanced
        if view_name == "train_natural":
            return self.train_natural
        raise ValueError(
            f"Unsupported training view {view_name!r}; expected 'train_balanced' or 'train_natural'."
        )


def _validate_zip_member_path(info: zipfile.ZipInfo) -> tuple[str, str] | None:
    """Validate a single ZIP entry for path traversal, symlinks, and depth.

    Returns `(prefix, basename)` for regular files, or `None` for safe directory entries.
    """
    raw_name = info.filename
    if "\x00" in raw_name:
        raise UnsafeArchiveError("ZIP member path contains NUL byte.")
    if "\\" in raw_name:
        raise UnsafeArchiveError(f"ZIP member path contains unsafe backslash: {raw_name!r}")
    if raw_name.startswith("/"):
        raise UnsafeArchiveError(f"ZIP member path is absolute: {raw_name!r}")

    # Detect Unix symlinks encoded in external_attr.
    unix_mode = (info.external_attr >> 16) & 0o170000
    if unix_mode == stat.S_IFLNK:
        raise UnsafeArchiveError(f"ZIP archive contains prohibited symlink entry: {raw_name!r}")

    posix = PurePosixPath(raw_name)
    parts = posix.parts
    if not parts:
        raise UnsafeArchiveError("ZIP archive contains empty member name.")
    for part in parts:
        if part in ("..", "") or ":" in part:
            raise UnsafeArchiveError(f"ZIP member path contains unsafe segment: {raw_name!r}")

    if info.is_dir() or raw_name.endswith("/"):
        if len(parts) > 1:
            raise UnsafeArchiveError(
                f"ZIP archive contains unexpected nested directory: {raw_name!r}"
            )
        return None

    if len(parts) == 1:
        return ("", parts[0])
    if len(parts) == 2:
        return (parts[0], parts[1])
    raise UnsafeArchiveError(
        f"ZIP member exceeds permitted nesting depth (max 1 prefix dir): {raw_name!r}"
    )


def _read_zip_members_in_memory(
    zip_path: Path,
    *,
    max_uncompressed_bytes: int = DEFAULT_MAX_UNCOMPRESSED_BYTES,
) -> tuple[bytes, dict[str, bytes]]:
    """Read and validate all members from a ZIP file strictly in memory."""
    archive_bytes = zip_path.read_bytes()
    members: dict[str, bytes] = {}
    prefixes: set[str] = set()
    seen_raw_names: set[str] = set()
    declared_uncompressed = 0
    actual_uncompressed = 0

    try:
        with zipfile.ZipFile(io.BytesIO(archive_bytes), mode="r") as zf:
            for info in zf.infolist():
                if info.filename in seen_raw_names:
                    raise UnsafeArchiveError(
                        f"ZIP archive contains duplicate entry: {info.filename!r}"
                    )
                seen_raw_names.add(info.filename)

                parsed = _validate_zip_member_path(info)
                if parsed is None:
                    continue
                prefix, basename = parsed
                prefixes.add(prefix)
                if basename in members:
                    raise UnsafeArchiveError(
                        f"ZIP archive contains ambiguous duplicate filename: {basename!r}"
                    )
                if basename not in ALLOWED_FILENAMES and basename.endswith((".csv", ".json")):
                    raise UnsafeArchiveError(
                        f"ZIP archive contains unexpected data/config member: {basename!r}"
                    )
                declared_uncompressed += max(0, int(info.file_size))
                if declared_uncompressed > max_uncompressed_bytes:
                    raise UnsafeArchiveError(
                        f"ZIP archive declared uncompressed size ({declared_uncompressed} B) "
                        f"exceeds safety cap ({max_uncompressed_bytes} B)."
                    )
                if basename in ALLOWED_FILENAMES:
                    data = zf.read(info)
                    actual_uncompressed += len(data)
                    if actual_uncompressed > max_uncompressed_bytes:
                        raise UnsafeArchiveError(
                            f"ZIP archive actual uncompressed size ({actual_uncompressed} B) "
                            f"exceeds safety cap ({max_uncompressed_bytes} B)."
                        )
                    members[basename] = data
    except zipfile.BadZipFile as exc:
        raise UnsafeArchiveError(f"Invalid or corrupted ZIP archive: {exc}") from exc

    if len(prefixes) > 1:
        raise UnsafeArchiveError(
            f"ZIP archive mixes multiple root prefixes: {sorted(prefixes)}"
        )
    missing = sorted(REQUIRED_FILES - set(members))
    if missing:
        raise LoaderError(f"ZIP archive is missing required files: {missing}")

    return archive_bytes, members


def _read_directory_members(dir_path: Path) -> dict[str, bytes]:
    """Read required and known optional files from an external training directory."""
    if not dir_path.is_dir():
        raise LoaderError(f"Dataset directory does not exist: {dir_path}")

    # Support either direct directory or directory containing a single `training/` folder.
    base = dir_path
    if not (base / "manifest.json").is_file() and (base / "training" / "manifest.json").is_file():
        base = base / "training"

    members: dict[str, bytes] = {}
    for entry in base.iterdir():
        if entry.is_symlink():
            raise UnsafeArchiveError(f"Prohibited symlink in dataset directory: {entry.name!r}")
        if entry.is_file():
            if entry.name not in ALLOWED_FILENAMES and entry.name.endswith((".csv", ".json")):
                raise UnsafeArchiveError(
                    f"Unexpected data/config file in dataset directory: {entry.name!r}"
                )
            if entry.name in ALLOWED_FILENAMES:
                members[entry.name] = entry.read_bytes()

    missing = sorted(REQUIRED_FILES - set(members))
    if missing:
        raise LoaderError(f"Dataset directory is missing required files: {missing}")
    return members


def _parse_csv_bytes(raw: bytes, *, dataset_name: str) -> pd.DataFrame:
    """Parse UTF-8 CSV strictly without NA coercion (preserves Tagalog 'NA')."""
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise SchemaError(f"{dataset_name}: invalid UTF-8 encoding: {exc}") from exc

    df = pd.read_csv(
        io.StringIO(text),
        dtype=str,
        keep_default_na=False,
        na_filter=False,
    )
    validate_contract_columns(list(df.columns), require_exact_order=True, dataset_name=dataset_name)
    return df


def _parse_manifest_bytes(raw: bytes) -> dict[str, Any]:
    """Parse and structurally validate `manifest.json`."""
    try:
        obj = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ManifestError(f"Corrupted manifest.json: {exc}") from exc

    if not isinstance(obj, dict):
        raise ManifestError("manifest.json must be a JSON object.")

    required_keys = (
        "seed",
        "source",
        "source_sha256",
        "label_encoding",
        "modeling_text_field",
        "train_natural",
        "train_balanced",
        "dev_rows",
        "test_rows",
    )
    missing = [k for k in required_keys if k not in obj]
    if missing:
        raise ManifestError(f"manifest.json missing required keys: {missing}")

    encoding = obj["label_encoding"]
    if (
        not isinstance(encoding, dict)
        or encoding.get("1") != "actionable"
        or encoding.get("0") != "other"
        or encoding.get("pos_label") != POS_LABEL
    ):
        raise ManifestError(
            "manifest.json label_encoding must map '1'->'actionable', '0'->'other', pos_label=1."
        )

    if obj["modeling_text_field"] != ALLOWED_TEXT_COL:
        raise ManifestError(
            f"manifest.json modeling_text_field must be {ALLOWED_TEXT_COL!r}, "
            f"got {obj['modeling_text_field']!r}."
        )
    if not isinstance(obj["train_natural"], dict) or not isinstance(obj["train_balanced"], dict):
        raise ManifestError(
            "manifest.json 'train_natural' and 'train_balanced' entries must be JSON objects."
        )
    if isinstance(obj["seed"], bool) or not isinstance(obj["seed"], int):
        raise ManifestError("manifest.json 'seed' must be an integer.")
    return obj


def _reconcile_manifest(
    manifest: dict[str, Any],
    *,
    train_natural: pd.DataFrame,
    train_balanced: pd.DataFrame,
    dev: pd.DataFrame,
    test: pd.DataFrame | None,
) -> list[str]:
    """Compare every numeric claim in `manifest.json` against the loaded DataFrames."""
    mismatches: list[str] = []

    def _check(name: str, expected: Any, actual: Any) -> None:
        if expected != actual:
            mismatches.append(f"{name}: manifest={expected!r} != actual={actual!r}")

    y_nat = parse_binary_labels(train_natural, dataset_name="train_natural.csv")
    y_bal = parse_binary_labels(train_balanced, dataset_name="train_balanced.csv")
    parse_binary_labels(dev, dataset_name="dev.csv")

    nat_pos = int((y_nat == 1).sum())
    nat_neg = int((y_nat == 0).sum())
    bal_pos = int((y_bal == 1).sum())
    bal_neg = int((y_bal == 0).sum())

    nat_meta = manifest["train_natural"]
    bal_meta = manifest["train_balanced"]

    _check("train_natural.rows", nat_meta.get("rows"), len(train_natural))
    _check("train_natural.actionable", nat_meta.get("actionable"), nat_pos)
    _check("train_natural.other", nat_meta.get("other"), nat_neg)
    expected_rate = round(nat_pos / len(train_natural), 4) if len(train_natural) else 0.0
    if nat_meta.get("actionable_rate") is None or abs(float(nat_meta["actionable_rate"]) - expected_rate) > 1e-4:
        mismatches.append(
            f"train_natural.actionable_rate: manifest={nat_meta.get('actionable_rate')!r} != actual={expected_rate!r}"
        )

    _check("train_balanced.rows", bal_meta.get("rows"), len(train_balanced))
    _check("train_balanced.actionable", bal_meta.get("actionable"), bal_pos)
    _check("train_balanced.other", bal_meta.get("other"), bal_neg)
    _check("train_balanced.negatives_dropped", bal_meta.get("negatives_dropped"), nat_neg - bal_neg)
    _check(
        "train_balanced.posts_kept",
        bal_meta.get("posts_kept"),
        int(train_balanced["post_id"].nunique()),
    )
    _check(
        "train_balanced.posts_in_natural_train",
        bal_meta.get("posts_in_natural_train"),
        int(train_natural["post_id"].nunique()),
    )
    _check("dev_rows", manifest.get("dev_rows"), len(dev))

    if test is not None:
        parse_binary_labels(test, dataset_name="test.csv")
        _check("test_rows", manifest.get("test_rows"), len(test))

    # Ensure unique IDs in loaded splits immediately.
    for split_name, frame in (
        ("train_natural.csv", train_natural),
        ("train_balanced.csv", train_balanced),
        ("dev.csv", dev),
    ):
        if frame[ID_COL].nunique() != len(frame):
            mismatches.append(f"{split_name}: duplicate {ID_COL} values detected")
    if test is not None and test[ID_COL].nunique() != len(test):
        mismatches.append(f"test.csv: duplicate {ID_COL} values detected")

    return mismatches


def load_training_bundle(
    source_path: str | Path,
    *,
    allow_test: bool = False,
    expected_archive_sha256: str | None = None,
    expected_member_sha256: dict[str, str] | None = None,
    strict_manifest: bool = True,
    max_uncompressed_bytes: int = DEFAULT_MAX_UNCOMPRESSED_BYTES,
) -> DatasetBundle:
    """Load the training bundle in memory from a ZIP archive or external directory.

    By default `allow_test=False`: `test.csv` is hashed for provenance only and
    never parsed into memory, and accessing `bundle.test` raises
    `TestSplitLockedError`.
    """
    path = Path(source_path)
    if not path.exists():
        raise LoaderError(f"Dataset source does not exist: {path}")

    archive_sha256: str | None = None
    archive_size_bytes: int | None = None
    if path.is_file():
        source_kind = "zip"
        archive_bytes, members = _read_zip_members_in_memory(
            path, max_uncompressed_bytes=max_uncompressed_bytes
        )
        archive_size_bytes = len(archive_bytes)
        archive_sha256 = sha256_bytes(archive_bytes)
        if expected_archive_sha256 is not None and archive_sha256 != expected_archive_sha256.lower():
            raise ChecksumMismatchError(
                f"Archive SHA-256 mismatch: expected {expected_archive_sha256.lower()}, "
                f"got {archive_sha256}"
            )
    elif path.is_dir():
        source_kind = "directory"
        members = _read_directory_members(path)
    else:
        raise LoaderError(f"Unsupported dataset source path: {path}")

    member_digests: dict[str, MemberDigest] = {
        name: MemberDigest(
            filename=name,
            size_bytes=len(blob),
            raw_sha256=sha256_bytes(blob),
            lf_sha256=sha256_bytes(to_lf_bytes(blob)),
        )
        for name, blob in sorted(members.items())
    }

    if expected_member_sha256:
        for fname, exp_hash in expected_member_sha256.items():
            digest = member_digests.get(fname)
            if digest is None:
                raise ChecksumMismatchError(f"Expected member missing from bundle: {fname!r}")
            if digest.raw_sha256 != exp_hash.lower():
                raise ChecksumMismatchError(
                    f"Member SHA-256 mismatch for {fname!r}: expected {exp_hash.lower()}, "
                    f"got {digest.raw_sha256}"
                )

    manifest = _parse_manifest_bytes(members["manifest.json"])

    train_natural = _parse_csv_bytes(members["train_natural.csv"], dataset_name="train_natural.csv")
    train_balanced = _parse_csv_bytes(
        members["train_balanced.csv"], dataset_name="train_balanced.csv"
    )
    dev = _parse_csv_bytes(members["dev.csv"], dataset_name="dev.csv")
    test: pd.DataFrame | None = (
        _parse_csv_bytes(members["test.csv"], dataset_name="test.csv") if allow_test else None
    )

    mismatches = _reconcile_manifest(
        manifest,
        train_natural=train_natural,
        train_balanced=train_balanced,
        dev=dev,
        test=test,
    )
    if strict_manifest and mismatches:
        raise ManifestError(
            "manifest.json failed reconciliation against CSVs: " + "; ".join(mismatches)
        )

    upstream_csv_match = all(
        member_digests[fname].raw_sha256 == ref_hash
        for fname, ref_hash in UPSTREAM_D81A00B_MEMBER_SHA256.items()
    )
    manifest_source_sha = str(manifest.get("source_sha256", ""))
    stale_manifest = False
    stale_reason: str | None = None
    if upstream_csv_match and manifest_source_sha == UPSTREAM_6193B4D_DATASET_V2_CRLF_SHA256:
        stale_manifest = True
        stale_reason = (
            "manifest.source_sha256 matches CRLF-reserialized 6193b4d dataset_v2.csv "
            "rather than d81a00b dataset_v2.csv (LF 0e79993b... / CRLF c2f37240...) "
            "because 136 verification flags were updated in 81356d64 without regenerating manifest.json."
        )
    elif upstream_csv_match and manifest_source_sha != UPSTREAM_D81A00B_DATASET_V2_LF_SHA256:
        stale_manifest = True
        stale_reason = (
            "manifest.source_sha256 does not match the pinned d81a00b dataset_v2.csv LF digest."
        )

    provenance = DatasetProvenance(
        source_kind=source_kind,
        archive_sha256=archive_sha256,
        archive_size_bytes=archive_size_bytes,
        member_digests=member_digests,
        manifest=manifest,
        manifest_source_sha256=manifest_source_sha,
        upstream_d81a00b_csv_match=upstream_csv_match,
        stale_manifest_source_sha256=stale_manifest,
        stale_manifest_reason=stale_reason,
        manifest_mismatches=tuple(mismatches),
    )

    return DatasetBundle(
        train_natural=train_natural,
        train_balanced=train_balanced,
        dev=dev,
        test=test,
        allow_test=allow_test,
        provenance=provenance,
    )
