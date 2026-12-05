"""Configuration settings for the ios-h5-devtools daemon."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(slots=True)
class Settings:
    host: str = os.environ.get("IOS_H5_DEVTOOLS_HOST", "127.0.0.1")
    port: int = int(os.environ.get("IOS_H5_DEVTOOLS_PORT", "9333"))
    baguette_origin: str = os.environ.get(
        "IOS_H5_DEVTOOLS_BAGUETTE_ORIGIN", "http://127.0.0.1:8421"
    )
    network_max_resource_buffer: int = int(
        os.environ.get("IOS_H5_DEVTOOLS_NET_RES_BUF", "10000000")
    )
    network_max_total_buffer: int = int(
        os.environ.get("IOS_H5_DEVTOOLS_NET_TOTAL_BUF", "20000000")
    )
    mock_mode: bool = os.environ.get("IOS_H5_DEVTOOLS_MOCK", "0") == "1"
    lang: str = os.environ.get("IOS_H5_DEVTOOLS_LANG", "")
    frontend_dist_dir: Path = Path(
        os.environ.get(
            "IOS_H5_DEVTOOLS_FRONTEND_DIST",
            str(Path(__file__).resolve().parents[2] / "frontend" / "dist"),
        )
    )


settings = Settings()
