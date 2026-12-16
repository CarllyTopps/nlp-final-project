"""CivicLens reproducible NLP pipeline foundation."""

from __future__ import annotations

__version__ = "0.1.0"

from .api import ServiceConfig, create_app, run_server
from .export_browser import export_checkpoint_for_browser
from .topics import TopicConfig, discover_topics

__all__ = [
    "__version__",
    "ServiceConfig",
    "TopicConfig",
    "create_app",
    "discover_topics",
    "export_checkpoint_for_browser",
    "run_server",
]
